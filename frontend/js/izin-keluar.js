/* ==========================================================================
   PORTAL IZIN KELUAR — PIN AUTENTIKASI + NETFLIX PROFILE + AUTO-SCAN QR
   ========================================================================== */
const API_URL = "https://script.google.com/macros/s/AKfycbxR0bwVJCXQY5DQKawqOBQO6vNwU8UMFLJ3AuBytSRgQR3TW9rJZ0r58JGkL2u_HxYMhw/exec";

const IZIN_KELUAR_SESSION_KEY = "izin_keluar_daily_session";
const THEME_STORAGE_KEY = "sisensi_active_theme";
const STUDENTS_CACHE_KEY = "izin_keluar_students_cache_v2";
const OFFICER_PHOTOS_CACHE_KEY = "izin_keluar_officer_photos_v1";
const SMART_POLL_INTERVAL_MS = 60000; // 1 menit
const SYSTEM_CONFIG_CACHE_KEY = "sisensi_system_config_v1";
const IZIN_DATA_CACHE_KEY = "izin_keluar_data_cache_v1";
const IZIN_OFFLINE_QUEUE_KEY = "izin_keluar_offline_queue_v1";

const IzinKeluarApp = {
  users: [],
  activeOfficer: null,
  izinList: [],
  activeFilter: "all",
  searchQuery: "",
  studentsMap: {},
  lastUndoContext: null,
  undoTimer: null,
  idleResetTimer: null,
  pollTimer: null,
  isVerifyingPin: false,
  isScanning: false,
  isFetching: false,
  lastSyncTimeStr: "",

  init() {
    this.cleanupLegacyStorage();
    this.initTheme();
    this.initSystemBranding();
    this.startLiveClock();
    this.bindEvents();
    this.preloadCachedOfficerPhotos();
    this.loadStudentsCache();
    this.loadIzinLocalCache();
    this.restoreDailySession();

    if (!navigator.onLine) this.setConnectionStatus("offline");
    window.addEventListener("offline", () => this.setConnectionStatus("offline"));
    window.addEventListener("online", async () => {
      await this.flushOfflineQueue();
      if (this.activeOfficer) this.refreshDashboard(false);
      else this.setConnectionStatus("online");
    });
  },

  cleanupLegacyStorage() {
    try {
      localStorage.removeItem("pos_security_daily_session");
      localStorage.removeItem("pos_security_students_cache_v2");
      localStorage.removeItem("pos_security_officer_photos_v1");
    } catch (e) {}
  },

  getTodayKey() {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().split("T")[0];
  },

  applySystemBranding(cfg = {}) {
    const namaSekolah = String(cfg.nama_sekolah || "").trim();
    const logoUrl = String(cfg.logo_sekolah_direct_url || cfg.logo_sekolah_url || "").trim();

    if (namaSekolah) {
      const subEl = document.getElementById("headerNamaSekolah");
      if (subEl) subEl.textContent = namaSekolah;
      document.title = `Izin Keluar | ${namaSekolah}`;
    }

    if (logoUrl) {
      ["headerBrandLogo", "loginSchoolLogo", "idleSchoolLogo"].forEach(id => {
        const img = document.getElementById(id);
        if (img) {
          img.src = logoUrl;
          img.style.display = "block";
          img.onerror = () => { img.style.display = "none"; };
        }
      });

      const favicon = document.getElementById("appFavicon");
      if (favicon) favicon.href = logoUrl;
    }
  },

  async initSystemBranding() {
    // 1. Terapkan langsung dari cache lokal (0ms tanpa kedip)
    try {
      const cached = JSON.parse(localStorage.getItem(SYSTEM_CONFIG_CACHE_KEY) || "null");
      if (cached) this.applySystemBranding(cached);
    } catch (e) {}

    // 2. Sinkronisasi terbaru dari config_sistem di background
    try {
      const res = await fetch(`${API_URL}?action=getConfigSistem`);
      const result = await res.json();
      if (result && result.success && result.data) {
        this.applySystemBranding(result.data);
        localStorage.setItem(SYSTEM_CONFIG_CACHE_KEY, JSON.stringify(result.data));
      }
    } catch (e) {
      console.warn("Gagal memuat config_sistem:", e);
    }
  },

  initTheme() {
    const saved = localStorage.getItem(THEME_STORAGE_KEY) || "burgundy";
    this.selectTheme(saved, false);
  },

  selectTheme(themeName, save = true) {
    const clean = String(themeName || "burgundy").toLowerCase();
    document.documentElement.setAttribute("data-theme", clean);
    document.body.setAttribute("data-theme", clean);

    document.querySelectorAll(".theme-swatch-btn, .color-swatch").forEach(el => {
      const val = el.dataset.themeVal || el.dataset.theme;
      const isMatch = val === clean;
      el.classList.toggle("active", isMatch);
      el.classList.toggle("is-active", isMatch);
    });

    if (save) {
      localStorage.setItem(THEME_STORAGE_KEY, clean);
      document.getElementById("themePopover")?.classList.remove("is-open", "open");
    }
  },

  toggleThemePopover(e) {
    if (e) e.stopPropagation();
    document.getElementById("officerPopover")?.classList.remove("is-open");
    document.getElementById("themePopover")?.classList.toggle("is-open");
  },

  toggleOfficerPopover(e) {
    if (e) e.stopPropagation();
    document.getElementById("themePopover")?.classList.remove("is-open");
    document.getElementById("officerPopover")?.classList.toggle("is-open");
  },

  showLoading(text = "Login...") {
    const overlay = document.getElementById("loadingOverlay");
    const label = document.getElementById("loadingText");
    if (label) label.textContent = text;
    if (overlay) {
      overlay.classList.add("is-active");
      overlay.setAttribute("aria-hidden", "false");
    }
  },

  hideLoading() {
    const overlay = document.getElementById("loadingOverlay");
    if (overlay) {
      overlay.classList.remove("is-active");
      overlay.setAttribute("aria-hidden", "true");
    }
  },

  bindEvents() {
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".theme-picker-wrapper")) {
        document.getElementById("themePopover")?.classList.remove("is-open");
      }
      if (!e.target.closest(".officer-switcher-wrapper")) {
        document.getElementById("officerPopover")?.classList.remove("is-open");
      }
    });

    // Smart Polling: pause saat minimize/hidden, langsung fetch saat dibuka kembali
    document.addEventListener("visibilitychange", () => {
      const dash = document.getElementById("posDashboard");
      const isDashboardActive = dash && dash.style.display !== "none" && this.activeOfficer;
      if (!isDashboardActive) return;

      if (document.hidden) {
        this.stopSmartPolling();
      } else {
        this.refreshDashboard(false);
        this.startSmartPolling();
      }
    });

    const scanInput = document.getElementById("qrScanInput");
    if (scanInput) {
      scanInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const val = scanInput.value.trim();
          scanInput.value = "";
          if (val) this.handleQrScan(val);
        }
      });

      document.addEventListener("click", (e) => {
        const dash = document.getElementById("posDashboard");
        if (
          dash &&
          dash.style.display !== "none" &&
          !e.target.closest("button") &&
          !e.target.closest("input") &&
          !e.target.closest(".officer-switcher-wrapper") &&
          !e.target.closest(".theme-picker-wrapper")
        ) {
          scanInput.focus();
        }
      });
    }

    // Auto-submit PIN begitu 4 digit angka terisi
    const pinInput = document.getElementById("posPinInput");
    if (pinInput) {
      pinInput.addEventListener("input", () => {
        const digitsOnly = pinInput.value.replace(/\D/g, "").slice(0, 4);
        if (pinInput.value !== digitsOnly) {
          pinInput.value = digitsOnly;
        }
        if (digitsOnly.length === 4 && !IzinKeluarApp.isVerifyingPin) {
          IzinKeluarApp.submitPin();
        }
      });
    }
  },

  startLiveClock() {
    const tick = () => {
      const now = new Date();
      const dateStr = now.toLocaleDateString("id-ID", {
        weekday: "long", day: "numeric", month: "long", year: "numeric"
      });
      const timeStr = now.toTimeString().slice(0, 8);

      const dateEl = document.getElementById("idleDateText");
      const clockEl = document.getElementById("idleClockText");

      if (dateEl) dateEl.textContent = dateStr;
      if (clockEl) clockEl.textContent = timeStr;

      // Update rotasi jarum jam analog minimalis
      const hours = now.getHours() % 12;
      const minutes = now.getMinutes();
      const seconds = now.getSeconds();

      const secDeg = seconds * 6;
      const minDeg = minutes * 6 + seconds * 0.1;
      const hourDeg = hours * 30 + minutes * 0.5;

      const hourEl = document.getElementById("clockHourHand");
      const minEl = document.getElementById("clockMinuteHand");
      const secEl = document.getElementById("clockSecondHand");

      if (hourEl) hourEl.style.transform = `rotate(${hourDeg}deg)`;
      if (minEl) minEl.style.transform = `rotate(${minDeg}deg)`;
      if (secEl) secEl.style.transform = `rotate(${secDeg}deg)`;

      // Update live timer berjalan tiap detik khusus teks durasi siswa di luar
      if (!document.hidden) {
        document.querySelectorAll(".mon-duration-tag[data-waktu-keluar]").forEach(el => {
          const wk = el.getAttribute("data-waktu-keluar");
          if (wk) {
            el.textContent = `• ${this.formatLiveDurationOut(wk, now)}`;
          }
        });
      }
    };
    tick();
    setInterval(tick, 1000);
  },

  /* ========================================================================
     1. SESI HARIAN, PIN AUTENTIKASI & NETFLIX PROFILE SELECTOR
     ======================================================================== */
  preloadOfficerPhotos(usersList = [], waitMs = 0) {
    const urls = [...new Set(
      (Array.isArray(usersList) ? usersList : [])
        .map(u => (typeof u === "string" ? u : u?.foto_url))
        .filter(Boolean)
    )];

    if (urls.length === 0) return Promise.resolve();

    try {
      localStorage.setItem(OFFICER_PHOTOS_CACHE_KEY, JSON.stringify(urls));
    } catch (e) {}

    const decodeTasks = urls.map(url => new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        if (img.decode) {
          img.decode().then(resolve).catch(resolve);
        } else {
          resolve();
        }
      };
      img.onerror = resolve;
      img.src = url;
    }));

    const allDone = Promise.all(decodeTasks);
    if (!waitMs) return allDone;

    const timeout = new Promise(resolve => setTimeout(resolve, waitMs));
    return Promise.race([allDone, timeout]);
  },

  preloadCachedOfficerPhotos() {
    try {
      const savedUrls = JSON.parse(localStorage.getItem(OFFICER_PHOTOS_CACHE_KEY) || "[]");
      if (Array.isArray(savedUrls) && savedUrls.length > 0) {
        this.preloadOfficerPhotos(savedUrls, 0);
      }
    } catch (e) {}
  },

  togglePinVisibility() {
    const inputEl = document.getElementById("posPinInput");
    const toggleBtn = document.getElementById("togglePosPin");
    const eyeIcon = document.getElementById("posPinEyeIcon");
    if (!inputEl || !toggleBtn || !eyeIcon) return;

    const show = inputEl.type === "password";
    inputEl.type = show ? "text" : "password";
    toggleBtn.setAttribute("aria-pressed", String(show));
    toggleBtn.setAttribute("aria-label", show ? "Sembunyikan PIN" : "Tampilkan PIN");
    toggleBtn.setAttribute("title", show ? "Sembunyikan PIN" : "Tampilkan PIN");

    eyeIcon.innerHTML = show
      ? `<path d="M3 3l18 18"></path>
         <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"></path>
         <path d="M9.9 5.2A11 11 0 0 1 12 5c6.5 0 10 7 10 7a15 15 0 0 1-4 4.8"></path>
         <path d="M6.6 6.6C3.6 8.5 2 12 2 12s3.5 7 10 7c1 0 2-.2 2.9-.5"></path>`
      : `<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"></path>
         <circle cx="12" cy="12" r="3"></circle>`;
    inputEl.focus();
  },

  restoreDailySession() {
    const today = this.getTodayKey();
    try {
      const raw = JSON.parse(localStorage.getItem(IZIN_KELUAR_SESSION_KEY) || "null");
      if (raw && raw.date === today && raw.pinVerified) {
        this.users = Array.isArray(raw.users) ? raw.users : [];
        if (raw.activeOfficer) {
          this.activeOfficer = raw.activeOfficer;
          this.enterDashboard();
          return;
        }
        if (this.users.length > 0) {
          this.showNetflixProfiles(this.users);
          return;
        }
      }
    } catch (e) {}

    localStorage.removeItem(IZIN_KELUAR_SESSION_KEY);
    this.showPinGate();
  },

  saveDailySession() {
    localStorage.setItem(IZIN_KELUAR_SESSION_KEY, JSON.stringify({
      date: this.getTodayKey(),
      pinVerified: true,
      users: this.users,
      activeOfficer: this.activeOfficer
    }));
  },

  showPinGate() {
    this.stopSmartPolling();
    document.getElementById("posAuthGate").style.display = "flex";
    document.getElementById("pinGateCard").style.display = "grid";
    document.getElementById("netflixProfileScreen").style.display = "none";
    document.getElementById("posDashboard").style.display = "none";

    const inputEl = document.getElementById("posPinInput");
    if (inputEl) {
      inputEl.value = "";
      inputEl.type = "password";
      setTimeout(() => inputEl.focus(), 80);
    }
  },

  async submitPin(e) {
    if (e) e.preventDefault();
    if (IzinKeluarApp.isVerifyingPin) return;

    const inputEl = document.getElementById("posPinInput");
    const errEl = document.getElementById("pinErrorMsg");
    const btnEl = document.getElementById("btnVerifyPin");
    const pin = inputEl ? inputEl.value.trim() : "";

    if (pin.length < 4) {
      errEl.textContent = "Masukkan 4 digit PIN Autentikasi.";
      errEl.style.display = "block";
      inputEl?.focus();
      return;
    }

    IzinKeluarApp.isVerifyingPin = true;
    errEl.style.display = "none";
    if (inputEl) inputEl.disabled = true;
    if (btnEl) btnEl.disabled = true;
    IzinKeluarApp.showLoading("Login...");

    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "verifyPinIzinKeluar", pin })
      });
      const result = await res.json();

      if (!result || result.success !== true) {
        throw new Error(result?.message || "PIN Autentikasi salah.");
      }

      IzinKeluarApp.users = Array.isArray(result.users) ? result.users : [];
      IzinKeluarApp.activeOfficer = null;
      IzinKeluarApp.saveDailySession();
      if (inputEl) inputEl.value = "";

      if (IzinKeluarApp.users.length === 0) {
        throw new Error("Belum ada petugas aktif di sheet user_izin_keluar.");
      }

      IzinKeluarApp.showLoading("Menyiapkan profil...");
      await IzinKeluarApp.preloadOfficerPhotos(IzinKeluarApp.users, 1200);

      IzinKeluarApp.showNetflixProfiles(IzinKeluarApp.users);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.style.display = "block";
      if (inputEl) {
        inputEl.disabled = false;
        inputEl.value = "";
        setTimeout(() => inputEl.focus(), 60);
      }
    } finally {
      IzinKeluarApp.isVerifyingPin = false;
      IzinKeluarApp.hideLoading();
      if (inputEl) inputEl.disabled = false;
      if (btnEl) btnEl.disabled = false;
    }
  },

  getInitials(name) {
    const parts = String(name || "PT").trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  },

  showNetflixProfiles(usersList) {
    this.stopSmartPolling();
    document.getElementById("posAuthGate").style.display = "flex";
    document.getElementById("pinGateCard").style.display = "none";
    document.getElementById("netflixProfileScreen").style.display = "block";
    document.getElementById("posDashboard").style.display = "none";

    const grid = document.getElementById("netflixProfileGrid");
    grid.innerHTML = usersList.map(u => {
      const nama = u.nama_petugas || "Petugas";
      const id = u.id_petugas || "";
      const initials = this.getInitials(nama);
      const imgHtml = u.foto_url
        ? `<img src="${this.escapeHtml(u.foto_url)}" alt="${this.escapeHtml(nama)}" onerror="this.style.display='none'; this.nextElementSibling.style.display='block';">
           <span class="netflix-initials" style="display:none;">${initials}</span>`
        : `<span class="netflix-initials">${initials}</span>`;

      return `
        <button type="button" class="netflix-card" onclick="IzinKeluarApp.selectOfficer('${this.escapeHtml(id)}')">
          <div class="netflix-portrait-frame">${imgHtml}</div>
          <div class="netflix-name">${this.escapeHtml(nama)}</div>
        </button>
      `;
    }).join("");
  },

  selectOfficer(idPetugas) {
    const found = this.users.find(u => String(u.id_petugas) === String(idPetugas));
    if (!found) return;

    this.activeOfficer = found;
    this.saveDailySession();
    document.getElementById("officerPopover")?.classList.remove("is-open");
    this.enterDashboard();
    this.showToast(`Petugas aktif: ${found.nama_petugas}`, "success", 2200);
  },

  openProfileScreen() {
    document.getElementById("officerPopover")?.classList.remove("is-open");
    this.showNetflixProfiles(this.users);
  },

  lockPortal() {
    localStorage.removeItem(IZIN_KELUAR_SESSION_KEY);
    this.activeOfficer = null;
    this.users = [];
    this.stopSmartPolling();
    this.showPinGate();
  },

  enterDashboard() {
    document.getElementById("posAuthGate").style.display = "none";
    document.getElementById("posDashboard").style.display = "grid";

    this.renderOfficerSwitcher();
    this.refreshDashboard(false);
    this.startSmartPolling();

    setTimeout(() => document.getElementById("qrScanInput")?.focus(), 100);
  },

  startSmartPolling() {
    this.stopSmartPolling();
    const scheduleNext = () => {
      this.pollTimer = setTimeout(async () => {
        if (!document.hidden && this.activeOfficer) {
          await this.refreshDashboard(false);
        }
        if (!document.hidden && this.activeOfficer) {
          scheduleNext();
        }
      }, SMART_POLL_INTERVAL_MS);
    };
    scheduleNext();
  },

  stopSmartPolling() {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  },

  renderOfficerSwitcher() {
    const nameEl = document.getElementById("activeOfficerName");
    const photoEl = document.getElementById("activeOfficerPhoto");
    const initialsEl = document.getElementById("activeOfficerInitials");
    const listEl = document.getElementById("officerQuickList");

    if (this.activeOfficer) {
      const nama = this.activeOfficer.nama_petugas || "Petugas";
      const initials = this.getInitials(nama);
      if (nameEl) nameEl.textContent = nama;
      if (initialsEl) initialsEl.textContent = initials;

      if (photoEl && initialsEl) {
        if (this.activeOfficer.foto_url) {
          photoEl.src = this.activeOfficer.foto_url;
          photoEl.style.display = "block";
          initialsEl.style.display = "none";
          photoEl.onerror = () => {
            photoEl.style.display = "none";
            initialsEl.style.display = "flex";
          };
        } else {
          photoEl.style.display = "none";
          initialsEl.style.display = "flex";
        }
      }
    }

    if (listEl) {
      const otherUsers = this.users.filter(
        u => !this.activeOfficer || String(u.id_petugas) !== String(this.activeOfficer.id_petugas)
      );

      if (otherUsers.length === 0) {
        listEl.innerHTML = `<div class="officer-quick-empty">Tidak ada petugas lain</div>`;
      } else {
        listEl.innerHTML = otherUsers.map(u => {
          const nama = u.nama_petugas || "Petugas";
          const initials = this.getInitials(nama);
          const avatarHtml = u.foto_url
            ? `<img src="${this.escapeHtml(u.foto_url)}" alt="" onerror="this.remove()">`
            : initials;
          return `
            <button type="button" class="officer-quick-item"
              onclick="IzinKeluarApp.selectOfficer('${this.escapeHtml(u.id_petugas)}')">
              <span class="officer-mini-avatar">${avatarHtml}</span>
              <span>${this.escapeHtml(nama)}</span>
            </button>
          `;
        }).join("");
      }
    }
  },

  /* ========================================================================
     2. CACHE DATABASE SISWA, FORMAT KELAS & DATA DASHBOARD
     ======================================================================== */
  formatNamaKelas(idRombel, tingkat) {
    const raw = String(idRombel || "").trim();
    if (!raw) return "-";

    if (/\b(XII|XI|X)\b/i.test(raw) && !raw.includes("-A25") && raw.includes(" ")) {
      return raw;
    }

    const parts = raw.split("-");
    const jurusan = parts[0] || "";
    const subPart = parts[1] || "";
    const subKelas = subPart.replace(/[0-9]/g, "").trim();
    const tkt = String(tingkat || "").trim();

    if (jurusan && tkt && subKelas) {
      return `${jurusan.toUpperCase()} ${tkt.toUpperCase()}-${subKelas.toUpperCase()}`;
    }

    return raw;
  },

  setConnectionStatus(state) {
    const statusBar = document.getElementById("statusBar");
    const statusText = document.getElementById("statusText");
    if (!statusBar || !statusText) return;

    statusBar.classList.remove("online", "updating", "offline");
    statusBar.classList.add(state);

    if (state === "updating") {
      statusText.textContent = "Update";
      statusBar.title = "Sedang menyinkronkan data...";
    } else if (state === "online") {
      statusText.textContent = "Online";
      const syncInfo = this.lastSyncTimeStr ? `Terakhir diperbarui: ${this.lastSyncTimeStr} • ` : "";
      statusBar.title = `${syncInfo}Klik untuk refresh data`;
    } else {
      statusText.textContent = "Offline";
      statusBar.title = "Koneksi terputus • Klik untuk coba lagi";
    }
  },

  async loadStudentsCache() {
    const today = this.getTodayKey();
    try {
      const cached = JSON.parse(localStorage.getItem(STUDENTS_CACHE_KEY) || "null");
      if (cached && cached.date === today && cached.map && Object.keys(cached.map).length > 0) {
        this.studentsMap = cached.map;
        this.preloadApprovedStudentPhotos();
        return;
      }

      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "getScannerDashboardData" })
      });
      const result = await res.json();
      const rawStudents = result?.students || {};
      const compactMap = {};

      Object.keys(rawStudents).forEach(nisKey => {
        const s = rawStudents[nisKey] || {};
        const cleanId = String(nisKey).trim();
        if (!cleanId) return;
        const rawKelas = s.class || s.kelas || "";
        const tingkat = s.tingkat || "";
        compactMap[cleanId] = {
          name: s.name || s.nama || "",
          kelas: this.formatNamaKelas(rawKelas, tingkat),
          photo: s.photo || s.foto || ""
        };
      });

      if (Object.keys(compactMap).length > 0) {
        this.studentsMap = compactMap;
        this.preloadApprovedStudentPhotos();
        try {
          localStorage.setItem(STUDENTS_CACHE_KEY, JSON.stringify({ date: today, map: compactMap }));
        } catch (storageErr) {}
      }
    } catch (e) {
      console.warn("Gagal memuat cache siswa:", e);
    }
  },

  preloadApprovedStudentPhotos() {
    if (!this.izinList.length || !Object.keys(this.studentsMap).length) return;
    this.izinList.forEach(item => {
      const id = String(item.id_siswa || "").trim();
      const photoUrl = this.studentsMap[id]?.photo;
      if (photoUrl) {
        const img = new Image();
        img.src = photoUrl;
        if (img.decode) img.decode().catch(() => {});
      }
    });
  },

  getCachedStudent(idSiswa) {
    const cleanId = String(idSiswa || "").trim();
    return this.studentsMap[cleanId] || null;
  },

  /* --- HELPER CACHE & ANTREAN OFFLINE --- */
  getOfflineQueue() {
    try {
      const today = this.getTodayKey();
      const raw = JSON.parse(localStorage.getItem(IZIN_OFFLINE_QUEUE_KEY) || "null");
      if (raw && raw.date === today && Array.isArray(raw.items)) return raw.items;
    } catch (e) {}
    return [];
  },

  saveOfflineQueue(items) {
    localStorage.setItem(IZIN_OFFLINE_QUEUE_KEY, JSON.stringify({
      date: this.getTodayKey(),
      items
    }));
    if (!navigator.onLine) this.setConnectionStatus("offline");
  },

  loadIzinLocalCache() {
    try {
      const today = this.getTodayKey();
      const raw = JSON.parse(localStorage.getItem(IZIN_DATA_CACHE_KEY) || "null");
      if (raw && raw.date === today && Array.isArray(raw.data)) {
        this.izinList = raw.data;
        this.updateCounters();
        this.renderMonitoringList();
      }
    } catch (e) {}
  },

  saveIzinLocalCache() {
    try {
      localStorage.setItem(IZIN_DATA_CACHE_KEY, JSON.stringify({
        date: this.getTodayKey(),
        data: this.izinList
      }));
    } catch (e) {}
  },

  setConnectionStatus(state) {
    const statusBar = document.getElementById("statusBar");
    const statusText = document.getElementById("statusText");
    if (!statusBar || !statusText) return;

    statusBar.classList.remove("online", "updating", "offline");
    statusBar.classList.add(state);

    const queueLen = this.getOfflineQueue().length;

    if (state === "updating") {
      statusText.textContent = queueLen > 0 ? `Sync (${queueLen})` : "Update";
      statusBar.title = "Sedang menyinkronkan data...";
    } else if (state === "online") {
      statusText.textContent = "Online";
      const syncInfo = this.lastSyncTimeStr ? `Terakhir diperbarui: ${this.lastSyncTimeStr} • ` : "";
      statusBar.title = `${syncInfo}Klik untuk refresh data`;
    } else {
      statusText.textContent = queueLen > 0 ? `Offline (${queueLen})` : "Offline";
      statusBar.title = queueLen > 0
        ? `${queueLen} catatan menunggu koneksi internet`
        : "Koneksi terputus • Gunakan tombol Catat Keluar/Kembali";
    }
  },

  async flushOfflineQueue() {
    const queue = this.getOfflineQueue();
    if (!queue.length || !navigator.onLine) return;

    this.setConnectionStatus("updating");
    const remaining = [];

    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      try {
        const res = await fetch(API_URL, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: "catatGerbangIzin",
            id_izin: item.id_izin,
            aksi: item.aksi,
            dicatat_oleh: item.dicatat_oleh,
            waktu_lokal: item.waktu_lokal,
            manual_fallback: true
          })
        });
        const result = await res.json();
        if (!result || result.success !== true) {
          // Jika ditolak karena sudah tercatat sebelumnya, anggap selesai agar tidak nyangkut
          console.warn("Skip item antrean:", result?.message);
        }
      } catch (err) {
        // Jika putus lagi di tengah jalan, simpan sisa antrean
        remaining.push(...queue.slice(i));
        this.saveOfflineQueue(remaining);
        this.setConnectionStatus("offline");
        return;
      }
    }

    this.saveOfflineQueue([]);
    this.showToast(`${queue.length} catatan offline berhasil disinkronkan.`, "success", 2500);
  },
  
async refreshDashboard(notify = false) {
    if (this.isFetching) return;

    if (!navigator.onLine) {
      this.loadIzinLocalCache();
      this.setConnectionStatus("offline");
      if (notify) this.showToast("Mode Offline — menampilkan data lokal.", "info");
      return;
    }

    // Pastikan antrean offline terkirim dulu sebelum tarik data server
    if (this.getOfflineQueue().length > 0) {
      await this.flushOfflineQueue();
    }

    this.isFetching = true;
    this.setConnectionStatus("updating");

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch(`${API_URL}?action=getDashboardIzinKeluar`, {
        signal: controller.signal
      });
      const result = await res.json();
      if (!result || result.success !== true) throw new Error(result?.message || "Gagal memuat data.");

      if (result.sekolah) {
        const brandEl = document.getElementById("headerNamaSekolah");
        if (brandEl && result.sekolah.nama) brandEl.textContent = result.sekolah.nama;
        if (result.sekolah.logo) {
          const idleLogo = document.getElementById("idleSchoolLogo");
          if (idleLogo) idleLogo.src = result.sekolah.logo;
        }
      }

      this.izinList = Array.isArray(result.data) ? result.data : [];
      this.saveIzinLocalCache();
      this.preloadApprovedStudentPhotos();
      this.updateCounters();
      this.renderMonitoringList();

      this.lastSyncTimeStr = new Date().toTimeString().slice(0, 8);
      this.setConnectionStatus("online");
      if (notify) this.showToast("Data gerbang diperbarui.", "success", 2000);
    } catch (err) {
      this.loadIzinLocalCache();
      this.setConnectionStatus("offline");
      if (notify) {
        const msg = err.name === "AbortError" ? "Koneksi timeout (mode offline aktif)." : err.message;
        this.showToast(msg, "error");
      }
    } finally {
      clearTimeout(timeoutId);
      this.isFetching = false;
    }
  },

  upsertIzinLocal(updatedItem) {
    if (!updatedItem || !updatedItem.id_izin) return;
    const idx = this.izinList.findIndex(i => i.id_izin === updatedItem.id_izin);
    if (idx >= 0) {
      this.izinList[idx] = Object.assign({}, this.izinList[idx], updatedItem);
    } else {
      this.izinList.unshift(updatedItem);
    }
    this.saveIzinLocalCache();
    this.updateCounters();
    this.renderMonitoringList();
  },

  updateCounters() {
    const outCount = this.izinList.filter(i => i.status_izin === "sedang_keluar").length;
    const doneCount = this.izinList.filter(i => i.status_izin === "selesai").length;

    const outEl = document.getElementById("countDiLuarText");
    const doneEl = document.getElementById("countSelesaiText");
    if (outEl) outEl.textContent = outCount;
    if (doneEl) doneEl.textContent = doneCount;

    const fAll = document.getElementById("fCountAll");
    const fOut = document.getElementById("fCountOut");
    const fDone = document.getElementById("fCountDone");
    if (fAll) fAll.textContent = this.izinList.length;
    if (fOut) fOut.textContent = outCount;
    if (fDone) fDone.textContent = doneCount;
  },

  setFilter(filterKey) {
    this.activeFilter = filterKey;
    document.querySelectorAll("#monitoringFilterTabs .mon-tab").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.filter === filterKey);
    });
    this.renderMonitoringList();
  },

  setSearchQuery(val) {
    this.searchQuery = String(val || "");
    const clearBtn = document.getElementById("btnClearMonSearch");
    if (clearBtn) {
      clearBtn.style.display = this.searchQuery.trim() ? "flex" : "none";
    }
    this.renderMonitoringList();
  },

  clearSearch(refocusScanner = false) {
    this.searchQuery = "";
    const inputEl = document.getElementById("monSearchInput");
    const clearBtn = document.getElementById("btnClearMonSearch");
    if (inputEl) inputEl.value = "";
    if (clearBtn) clearBtn.style.display = "none";
    this.renderMonitoringList();
    if (refocusScanner) {
      document.getElementById("qrScanInput")?.focus();
    }
  },
  
  formatLiveDurationOut(waktuKeluar, nowRef = new Date()) {
    const parts = String(waktuKeluar || "").split(":").map(Number);
    if (parts.length < 2 || isNaN(parts[0])) return "00:00:00 di luar";
    const outDate = new Date(
      nowRef.getFullYear(), nowRef.getMonth(), nowRef.getDate(),
      parts[0], parts[1], parts[2] || 0
    );
    const totalSec = Math.max(0, Math.floor((nowRef - outDate) / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;

    if (hrs > 0) {
      return `${hrs}j ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}d di luar`;
    }
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")} di luar`;
  },

  renderMonitoringList() {
    const container = document.getElementById("monitoringListContainer");
    if (!container) return;

    const priority = { sedang_keluar: 1, disetujui: 2, selesai: 3 };
    const sorted = [...this.izinList].sort((a, b) => {
      const pA = priority[a.status_izin] || 9;
      const pB = priority[b.status_izin] || 9;
      if (pA !== pB) return pA - pB;
      return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    });

    let filtered = this.activeFilter === "all"
      ? sorted
      : sorted.filter(i => i.status_izin === this.activeFilter);

    const q = this.searchQuery.trim().toLowerCase();
    if (q) {
      filtered = filtered.filter(i =>
        String(i.nama_siswa || "").toLowerCase().includes(q) ||
        String(i.kelas_siswa || "").toLowerCase().includes(q)
      );
    }

    if (filtered.length === 0) {
      const emptyMsg = q
        ? `Tidak ditemukan siswa dengan kata kunci "${this.escapeHtml(this.searchQuery.trim())}".`
        : `Belum ada izin pada hari ini.`;
      container.innerHTML = `<div class="monitoring-empty">${emptyMsg}</div>`;
      return;
    }

    const now = new Date();
    container.innerHTML = filtered.map(item => {
      const isPulang = item.mode_izin === "langsung_pulang";
      const st = item.status_izin;

      let pillHtml = "";
      if (isPulang) {
        pillHtml = `<span class="mon-status-pill pill-pulang">Pulang Lebih Awal</span>`;
      } else if (st === "sedang_keluar") {
        pillHtml = `<span class="mon-status-pill pill-out">Sedang di Luar</span>`;
      } else if (st === "disetujui") {
        pillHtml = `<span class="mon-status-pill pill-wait">Menunggu Keluar</span>`;
      } else {
        pillHtml = `<span class="mon-status-pill pill-done">Sudah Kembali</span>`;
      }

      let timeInfo = "";
      let actionBtn = "";

      if (isPulang) {
        timeInfo = `<span>Pulang disetujui pukul <strong>${this.escapeHtml(item.waktu_keputusan || item.waktu_keluar || "-")}</strong> (${this.escapeHtml(item.diproses_oleh || "Piket")})</span>`;
      } else {
        const keluarTxt = item.waktu_keluar
          ? `Keluar: <strong>${this.escapeHtml(item.waktu_keluar)}</strong> (${this.escapeHtml(item.dicatat_keluar_oleh || "-")})`
          : `Keluar: <strong>-</strong>`;
        const kembaliTxt = item.waktu_kembali
          ? `Kembali: <strong>${this.escapeHtml(item.waktu_kembali)}</strong> (${this.escapeHtml(item.dicatat_kembali_oleh || "-")})`
          : `Kembali: <strong>-</strong>`;

        const durasiHtml = st === "sedang_keluar"
          ? `<span class="mon-duration-tag" data-waktu-keluar="${this.escapeHtml(item.waktu_keluar)}">• ${this.formatLiveDurationOut(item.waktu_keluar, now)}</span>`
          : "";

        timeInfo = `<div class="mon-timestamps"><span>${keluarTxt}</span><span>${kembaliTxt}</span>${durasiHtml}</div>`;

        if (st === "disetujui") {
          actionBtn = `<button type="button" class="btn-mon-manual" onclick="IzinKeluarApp.manualRecord('${this.escapeHtml(item.id_izin)}', 'keluar')">Catat Keluar</button>`;
        } else if (st === "sedang_keluar") {
          actionBtn = `<button type="button" class="btn-mon-manual" onclick="IzinKeluarApp.manualRecord('${this.escapeHtml(item.id_izin)}', 'kembali')">Catat Kembali</button>`;
        }
      }

      return `
        <div class="mon-item-card ${st === "sedang_keluar" ? "is-out" : ""}">
          <div class="mon-item-top">
            <div>
              <div class="mon-student-name">${this.escapeHtml(item.nama_siswa)}</div>
              <div class="mon-student-meta">${this.escapeHtml(item.kelas_siswa)} • ${this.escapeHtml(item.alasan_izin || "-")}</div>
            </div>
            <div class="mon-badges">${pillHtml}</div>
          </div>
          <div class="mon-time-row">
            ${timeInfo}
            ${actionBtn}
          </div>
        </div>
      `;
    }).join("");
  },

  /* ========================================================================
     3. PROSES SCAN QR & MANUAL FALLBACK (0ms STUDENT LOOKUP + CLEAN LINES)
     ======================================================================== */
  buildDetailLinesHtml(lines) {
    return lines
      .filter(Boolean)
      .map(line => `<div class="scan-detail-line">${line}</div>`)
      .join("");
  },

  applyStudentPhotoToScanCard(idSiswa, namaSiswa) {
    const cached = this.getCachedStudent(idSiswa);
    const photoUrl = cached?.photo || "";
    const imgEl = document.getElementById("scanPhotoImg");
    const fallbackEl = document.getElementById("scanPhotoFallback");

    fallbackEl.textContent = this.getInitials(namaSiswa || cached?.name || "SW");

    if (photoUrl) {
      imgEl.src = photoUrl;
      imgEl.style.display = "block";
      fallbackEl.style.display = "none";
      imgEl.onerror = () => {
        imgEl.style.display = "none";
        fallbackEl.style.display = "block";
      };
    } else {
      imgEl.style.display = "none";
      fallbackEl.style.display = "block";
    }
  },

  renderScanningPending(rawQr) {
    clearTimeout(this.idleResetTimer);
    clearInterval(this.undoTimer);
    document.getElementById("btnUndoScan").style.display = "none";
    document.getElementById("idleBox").style.display = "none";
    document.getElementById("scanResultBox").style.display = "flex";

    const reasonEl = document.getElementById("scanReasonHighlight");
    if (reasonEl) {
      reasonEl.style.display = "none";
      reasonEl.innerHTML = "";
    }

    const badgeEl = document.getElementById("scanBadge");
    badgeEl.textContent = "VERIFIKASI IZIN";
    badgeEl.className = "scan-badge-top badge-pulang";

    const alertEl = document.getElementById("scanStatusAlert");
    alertEl.innerHTML = `<span class="inline-mini-spinner"></span>Memeriksa status izin...`;
    alertEl.className = "scan-status-alert status-warn";

    const cleanId = String(rawQr || "").trim();
    const cachedStudent = this.getCachedStudent(cleanId);
    const knownIzin = this.izinList.find(i => String(i.id_siswa || "").trim() === cleanId);

    const displayName = cachedStudent?.name || knownIzin?.nama_siswa || `ID: ${cleanId}`;
    const displayClass = cachedStudent?.kelas || knownIzin?.kelas_siswa || "-";

    document.getElementById("scanStudentName").textContent = displayName;
    document.getElementById("scanStudentClass").textContent = displayClass;
    document.getElementById("scanTimeDigital").textContent = new Date().toTimeString().slice(0, 8);
    document.getElementById("scanSubNote").innerHTML = "";

    this.applyStudentPhotoToScanCard(cleanId, displayName);
  },

  async handleQrScan(rawQr) {
    if (this.isScanning) return;

    if (!navigator.onLine) {
      this.setConnectionStatus("offline");
      this.showToast("Mode Offline: gunakan tombol Catat Keluar / Catat Kembali di daftar kanan.", "info", 3500);
      document.getElementById("qrScanInput")?.focus();
      return;
    }

    this.isScanning = true;

    const cleanQr = String(rawQr || "").trim();
    this.renderScanningPending(cleanQr);

    const petugas = this.activeOfficer?.nama_petugas || "Petugas Gerbang";
    const cachedStudent = this.getCachedStudent(cleanQr);

    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "catatGerbangIzin",
          id_siswa: cleanQr,
          dicatat_oleh: petugas
        })
      });
      const result = await res.json();
      const item = result.data || null;

      if (result.success) {
        this.flashBody("flash-success");
        if (result.readonly_pulang) {
          this.renderScanResult({
            type: "pulang",
            badge: "IZIN PULANG LANGSUNG",
            reason: item?.alasan_izin || "",
            alert: "VALID — SILAKAN PULANG",
            student: item,
            rawId: cleanQr,
            time: item?.waktu_keputusan || new Date().toTimeString().slice(0, 8),
            noteHtml: this.buildDetailLinesHtml([
              `Disetujui oleh: <strong>${this.escapeHtml(item?.diproses_oleh || "Piket")}</strong>`
            ]),
            canUndo: false
          });
        } else if (result.aksi_tercatat === "keluar") {
          this.renderScanResult({
            type: "ok",
            badge: "IZIN KELUAR & KEMBALI",
            reason: item?.alasan_izin || "",
            alert: "TERCATAT KELUAR SEKOLAH",
            student: item,
            rawId: cleanQr,
            time: item?.waktu_keluar,
            noteHtml: this.buildDetailLinesHtml([
              `Dicatat oleh: <strong>${this.escapeHtml(petugas)}</strong>`
            ]),
            canUndo: true,
            idIzin: item?.id_izin
          });
        } else if (result.aksi_tercatat === "kembali") {
          this.renderScanResult({
            type: "ok",
            badge: "IZIN KELUAR & KEMBALI",
            reason: item?.alasan_izin || "",
            alert: "TERCATAT KEMBALI KE SEKOLAH",
            student: item,
            rawId: cleanQr,
            time: item?.waktu_kembali,
            noteHtml: this.buildDetailLinesHtml([
              `Jam keluar: <strong>${this.escapeHtml(item?.waktu_keluar || "-")}</strong>`,
              `Dicatat kembali oleh: <strong>${this.escapeHtml(petugas)}</strong>`
            ]),
            canUndo: true,
            idIzin: item?.id_izin
          });
        }

        if (item) {
          this.upsertIzinLocal(item);
        } else {
          this.refreshDashboard(false);
        }
      } else {
        this.flashBody("flash-error");
        const fallbackStudent = item || {
          id_siswa: cleanQr,
          nama_siswa: cachedStudent?.name || `ID: ${cleanQr}`,
          kelas_siswa: cachedStudent?.kelas || "-"
        };

        let detailLines = [];
        if (result.code === "ALREADY_DONE" && item) {
          detailLines = [
            `Status: <strong>Izin sudah selesai</strong>`,
            `Keluar: <strong>${this.escapeHtml(item.waktu_keluar || "-")}</strong>`,
            `Kembali: <strong>${this.escapeHtml(item.waktu_kembali || "-")}</strong>`
          ];
        } else if (result.code === "COOLDOWN_1_MIN" && item) {
          detailLines = [
            `Tercatat keluar: <strong>${this.escapeHtml(item.waktu_keluar || "-")}</strong>`,
            `Keterangan: <strong>${this.escapeHtml(result.message || "Tunggu jeda 1 menit")}</strong>`
          ];
        } else {
          detailLines = [
            `Keterangan: <strong>${this.escapeHtml(result.message || "Izin tidak valid.")}</strong>`
          ];
        }

        this.renderScanResult({
          type: result.code === "COOLDOWN_1_MIN" ? "warn" : "err",
          badge: result.code === "COOLDOWN_1_MIN" ? "JEDA PENGAMAN 1 MENIT" : "BELUM ADA IZIN",
          reason: "",
          alert: result.code === "COOLDOWN_1_MIN" ? "SUDAH TERCATAT KELUAR" : "BELUM PENGAJUAN IZIN",
          student: fallbackStudent,
          rawId: cleanQr,
          time: new Date().toTimeString().slice(0, 8),
          noteHtml: this.buildDetailLinesHtml(detailLines),
          canUndo: false
        });
      }
    } catch (err) {
      this.flashBody("flash-error");
      this.resetToIdle();
      this.setConnectionStatus("offline");
      this.showToast("Koneksi terputus: gunakan tombol Catat Keluar / Catat Kembali di daftar kanan.", "error", 3500);
    } finally {
      this.isScanning = false;
      document.getElementById("qrScanInput")?.focus();
    }
  },

recordOfflineAction(idIzin, aksi, petugas) {
    const target = this.izinList.find(i => i.id_izin === idIzin);
    if (!target) {
      this.showToast("Data izin tidak ditemukan di cache lokal.", "error");
      return;
    }

    const nowStr = new Date().toTimeString().slice(0, 8);
    const updated = { ...target, updated_at: new Date().toISOString() };

    if (aksi === "keluar") {
      updated.status_izin = "sedang_keluar";
      updated.waktu_keluar = nowStr;
      updated.dicatat_keluar_oleh = petugas;
    } else if (aksi === "kembali") {
      updated.status_izin = "selesai";
      updated.waktu_kembali = nowStr;
      updated.dicatat_kembali_oleh = petugas;
    }

    const queue = this.getOfflineQueue();
    queue.push({
      id_izin: idIzin,
      aksi,
      dicatat_oleh: petugas,
      waktu_lokal: nowStr
    });

    this.upsertIzinLocal(updated);
    this.saveOfflineQueue(queue);
    this.setConnectionStatus("offline");
    this.showToast(`Tersimpan offline (${nowStr}). Akan disinkronkan saat online.`, "info", 3000);
  },

  async manualRecord(idIzin, aksi) {
    const petugas = this.activeOfficer?.nama_petugas || "Petugas Gerbang";

    if (!navigator.onLine) {
      this.recordOfflineAction(idIzin, aksi, petugas);
      return;
    }

    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "catatGerbangIzin",
          id_izin: idIzin,
          aksi,
          dicatat_oleh: petugas,
          manual_fallback: true
        })
      });
      const result = await res.json();
      if (!result.success) throw new Error(result.message);

      this.showToast(result.message, "success");
      if (result.data) {
        this.upsertIzinLocal(result.data);
      } else {
        await this.refreshDashboard(false);
      }
    } catch (err) {
      // Fallback otomatis ke offline jika fetch gagal karena RTO/DC
      if (!navigator.onLine || err instanceof TypeError || /failed to fetch/i.test(err?.message || "")) {
        this.recordOfflineAction(idIzin, aksi, petugas);
      } else {
        this.showToast(err.message, "error");
      }
    }
  },

  async undoLastScan() {
    if (!this.lastUndoContext?.idIzin) return;
    const { idIzin } = this.lastUndoContext;
    clearInterval(this.undoTimer);
    document.getElementById("btnUndoScan").style.display = "none";

    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "catatGerbangIzin",
          id_izin: idIzin,
          aksi: "batal",
          dicatat_oleh: this.activeOfficer?.nama_petugas || "Petugas Gerbang"
        })
      });
      const result = await res.json();
      if (!result.success) throw new Error(result.message);

      this.showToast(result.message, "info");
      this.resetToIdle();
      if (result.data) {
        this.upsertIzinLocal(result.data);
      } else {
        await this.refreshDashboard(false);
      }
    } catch (err) {
      this.showToast(err.message, "error");
    }
  },

  renderScanResult({ type, badge, reason, alert, student, rawId, time, noteHtml, canUndo, idIzin }) {
    document.getElementById("idleBox").style.display = "none";
    document.getElementById("scanResultBox").style.display = "flex";

    const badgeEl = document.getElementById("scanBadge");
    badgeEl.textContent = badge;
    badgeEl.className = "scan-badge-top " + (type === "pulang" ? "badge-pulang" : (type === "ok" ? "badge-kembali" : "badge-error"));

    const reasonEl = document.getElementById("scanReasonHighlight");
    if (reasonEl) {
      if (reason && String(reason).trim() && String(reason).trim() !== "-") {
        reasonEl.innerHTML = `Alasan: <strong>${this.escapeHtml(reason)}</strong>`;
        reasonEl.style.display = "inline-flex";
      } else {
        reasonEl.style.display = "none";
        reasonEl.innerHTML = "";
      }
    }

    const alertEl = document.getElementById("scanStatusAlert");
    alertEl.textContent = alert;
    alertEl.className = "scan-status-alert " + (type === "err" ? "status-err" : (type === "warn" ? "status-warn" : "status-ok"));

    const idSiswa = String(student?.id_siswa || rawId || "").trim();
    const cached = this.getCachedStudent(idSiswa);
    const displayName = student?.nama_siswa || cached?.name || "-";
    const displayClass = student?.kelas_siswa || cached?.kelas || "-";

    document.getElementById("scanStudentName").textContent = displayName;
    document.getElementById("scanStudentClass").textContent = displayClass;
    document.getElementById("scanTimeDigital").textContent = time || "-";
    document.getElementById("scanSubNote").innerHTML = noteHtml || "";

    this.applyStudentPhotoToScanCard(idSiswa, displayName);

    clearInterval(this.undoTimer);
    const undoBtn = document.getElementById("btnUndoScan");
    if (canUndo && idIzin) {
      this.lastUndoContext = { idIzin };
      let sec = 10;
      document.getElementById("undoCountdown").textContent = sec;
      undoBtn.style.display = "inline-block";
      this.undoTimer = setInterval(() => {
        sec--;
        if (sec <= 0) {
          clearInterval(this.undoTimer);
          undoBtn.style.display = "none";
          this.lastUndoContext = null;
        } else {
          document.getElementById("undoCountdown").textContent = sec;
        }
      }, 1000);
    } else {
      undoBtn.style.display = "none";
      this.lastUndoContext = null;
    }

    clearTimeout(this.idleResetTimer);
    this.idleResetTimer = setTimeout(() => this.resetToIdle(), 11000);
  },

  resetToIdle() {
    document.getElementById("scanResultBox").style.display = "none";
    document.getElementById("idleBox").style.display = "flex";
    document.getElementById("btnUndoScan").style.display = "none";
  },

  flashBody(cls) {
    document.body.classList.remove("flash-success", "flash-error");
    void document.body.offsetWidth;
    document.body.classList.add(cls);
  },

  escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  },

  showToast(message, type = "info", duration = 3000) {
    const toast = document.getElementById("appToast");
    toast.setAttribute("data-type", type);
    document.getElementById("toastTitle").textContent = type === "success" ? "Berhasil" : (type === "error" ? "Perhatian" : "Informasi");
    document.getElementById("toastIconBg").textContent = type === "success" ? "✓" : (type === "error" ? "!" : "ℹ");
    document.getElementById("toastMessage").textContent = message;
    toast.classList.add("is-visible");
    setTimeout(() => this.hideToast(), duration);
  },

  hideToast() {
    document.getElementById("appToast")?.classList.remove("is-visible");
  }
};

document.addEventListener("DOMContentLoaded", () => IzinKeluarApp.init());