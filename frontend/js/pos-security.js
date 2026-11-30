/* ==========================================================================
   POS SECURITY GERBANG — PIN HARIAN + NETFLIX PROFILE + AUTO-SCAN QR
   ========================================================================== */
const API_URL = "https://script.google.com/macros/s/AKfycbxR0bwVJCXQY5DQKawqOBQO6vNwU8UMFLJ3AuBytSRgQR3TW9rJZ0r58JGkL2u_HxYMhw/exec";

const POS_SESSION_KEY = "pos_security_daily_session";
const THEME_STORAGE_KEY = "sisensi_active_theme";
const STUDENTS_CACHE_KEY = "pos_security_students_cache_v1";
const SMART_POLL_INTERVAL_MS = 60000; // 1 menit
const OFFICER_PHOTOS_CACHE_KEY = "pos_security_officer_photos_v1";

const PosSecurityApp = {
  users: [],
  isVerifyingPin: false,
  activeOfficer: null,
  izinList: [],
  activeFilter: "all",
  studentsMap: {}, // Dictionary { [nis]: { name, kelas, photo } }
  lastUndoContext: null,
  undoTimer: null,
  idleResetTimer: null,
  pollTimer: null,
  isScanning: false,
  isFetching: false,
  lastSyncTimeStr: "",

  init() {
    this.initTheme();
    this.startLiveClock();
    this.bindEvents();
    this.preloadCachedOfficerPhotos(); // Preload foto security sejak halaman PIN terbuka
    this.loadStudentsCache();
    this.restoreDailySession();
  },

  getTodayKey() {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().split("T")[0];
  },

  initTheme() {
    const saved = localStorage.getItem(THEME_STORAGE_KEY) || "burgundy";
    this.selectTheme(saved, false);
  },

  selectTheme(themeName, save = true) {
    const clean = String(themeName || "burgundy").toLowerCase();
    document.body.setAttribute("data-theme", clean);
    document.querySelectorAll(".color-swatch").forEach(el => {
      el.classList.toggle("active", el.dataset.theme === clean);
    });
    if (save) {
      localStorage.setItem(THEME_STORAGE_KEY, clean);
      document.getElementById("themePopover")?.classList.remove("is-open");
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
        if (digitsOnly.length === 4 && !this.isVerifyingPin) {
          this.submitPin();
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
      const monDateEl = document.getElementById("monitoringDateLabel");

      if (dateEl) dateEl.textContent = dateStr;
      if (clockEl) clockEl.textContent = timeStr;
      if (monDateEl) monDateEl.textContent = dateStr;

      // Update live timer durasi siswa yang sedang di luar setiap 15 detik (saat tab aktif)
      if (!document.hidden && now.getSeconds() % 15 === 0 && this.izinList.some(i => i.status_izin === "sedang_keluar")) {
        this.renderMonitoringList();
      }
    };
    tick();
    setInterval(tick, 1000);
  },

  /* ========================================================================
     1. SESI HARIAN, PIN & NETFLIX PROFILE SELECTOR
     ======================================================================== */
  restoreDailySession() {
    const today = this.getTodayKey();
    try {
      const raw = JSON.parse(localStorage.getItem(POS_SESSION_KEY) || "null");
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

    localStorage.removeItem(POS_SESSION_KEY);
    this.showPinGate();
  },

  saveDailySession() {
    localStorage.setItem(POS_SESSION_KEY, JSON.stringify({
      date: this.getTodayKey(),
      pinVerified: true,
      users: this.users,
      activeOfficer: this.activeOfficer
    }));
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
  
  showLoading(text = "Memuat...") {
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
    if (this.isVerifyingPin) return;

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

    this.isVerifyingPin = true;
    errEl.style.display = "none";
    if (inputEl) inputEl.disabled = true;
    if (btnEl) btnEl.disabled = true;
    this.showLoading("Login...");

    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "verifyPinPosSecurity", pin })
      });
      const result = await res.json();

      if (!result || result.success !== true) {
        throw new Error(result?.message || "PIN Autentikasi salah.");
      }

      this.users = Array.isArray(result.users) ? result.users : [];
      this.activeOfficer = null;
      this.saveDailySession();
      if (inputEl) inputEl.value = "";

      if (this.users.length === 0) {
        throw new Error("Belum ada petugas aktif di sheet user_security.");
      }

      this.showLoading("Menyiapkan profil...");
      await this.preloadOfficerPhotos(this.users, 1200);

      this.showNetflixProfiles(this.users);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.style.display = "block";
      if (inputEl) {
        inputEl.disabled = false;
        inputEl.value = "";
        setTimeout(() => inputEl.focus(), 60);
      }
    } finally {
      this.isVerifyingPin = false;
      this.hideLoading();
      if (inputEl) inputEl.disabled = false;
      if (btnEl) btnEl.disabled = false;
    }
  },

  getInitials(name) {
    const parts = String(name || "SC").trim().split(/\s+/);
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
      const initials = this.getInitials(u.nama_security);
      const imgHtml = u.foto_url
        ? `<img src="${this.escapeHtml(u.foto_url)}" alt="${this.escapeHtml(u.nama_security)}" onerror="this.style.display='none'; this.nextElementSibling.style.display='block';">
           <span class="netflix-initials" style="display:none;">${initials}</span>`
        : `<span class="netflix-initials">${initials}</span>`;

      return `
        <button type="button" class="netflix-card" onclick="PosSecurityApp.selectOfficer('${this.escapeHtml(u.id_security)}')">
          <div class="netflix-portrait-frame">${imgHtml}</div>
          <div class="netflix-name">${this.escapeHtml(u.nama_security)}</div>
        </button>
      `;
    }).join("");
  },

  selectOfficer(idSecurity) {
    const found = this.users.find(u => String(u.id_security) === String(idSecurity));
    if (!found) return;

    this.activeOfficer = found;
    this.saveDailySession();
    document.getElementById("officerPopover")?.classList.remove("is-open");
    this.enterDashboard();
    this.showToast(`Petugas aktif: ${found.nama_security}`, "success", 2200);
  },

  openProfileScreen() {
    document.getElementById("officerPopover")?.classList.remove("is-open");
    this.showNetflixProfiles(this.users);
  },

  lockPos() {
    localStorage.removeItem(POS_SESSION_KEY);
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
      const nama = this.activeOfficer.nama_security || "Petugas";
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
        u => !this.activeOfficer || String(u.id_security) !== String(this.activeOfficer.id_security)
      );

      if (otherUsers.length === 0) {
        listEl.innerHTML = `<div class="officer-quick-empty">Tidak ada petugas lain</div>`;
      } else {
        listEl.innerHTML = otherUsers.map(u => {
          const initials = this.getInitials(u.nama_security);
          const avatarHtml = u.foto_url
            ? `<img src="${this.escapeHtml(u.foto_url)}" alt="" onerror="this.remove()">`
            : initials;
          return `
            <button type="button" class="officer-quick-item"
              onclick="PosSecurityApp.selectOfficer('${this.escapeHtml(u.id_security)}')">
              <span class="officer-mini-avatar">${avatarHtml}</span>
              <span>${this.escapeHtml(u.nama_security)}</span>
            </button>
          `;
        }).join("");
      }
    }
  },

  /* ========================================================================
     2. CACHE DATABASE SISWA & DATA DASHBOARD
     ======================================================================== */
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

      // Gunakan endpoint yang sama dengan app scanner agar struktur data & foto 100% seragam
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
        compactMap[cleanId] = {
          name: s.name || s.nama || "",
          kelas: s.class || s.kelas || "",
          photo: s.photo || s.foto || ""
        };
      });

      if (Object.keys(compactMap).length > 0) {
        this.studentsMap = compactMap;
        this.preloadApprovedStudentPhotos();
        try {
          localStorage.setItem(STUDENTS_CACHE_KEY, JSON.stringify({ date: today, map: compactMap }));
        } catch (storageErr) {
          console.warn("LocalStorage cache siswa penuh, tetap simpan di memori aktif.");
        }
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

  async refreshDashboard(notify = false) {
    if (this.isFetching) return;
    this.isFetching = true;
    this.setConnectionStatus("updating");

    try {
      const res = await fetch(`${API_URL}?action=getDashboardPosSecurity`);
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
      this.preloadApprovedStudentPhotos();
      this.updateCounters();
      this.renderMonitoringList();

      this.lastSyncTimeStr = new Date().toTimeString().slice(0, 8);
      this.setConnectionStatus("online");
      if (notify) this.showToast("Data pos diperbarui.", "success", 2000);
    } catch (err) {
      this.setConnectionStatus("offline");
      if (notify) this.showToast(err.message, "error");
    } finally {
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
    this.updateCounters();
    this.renderMonitoringList();
  },

  updateCounters() {
    const outCount = this.izinList.filter(i => i.status_izin === "sedang_keluar").length;
    const waitCount = this.izinList.filter(i => i.status_izin === "disetujui").length;
    const doneCount = this.izinList.filter(i => i.status_izin === "selesai").length;

    document.getElementById("countDiLuarText").textContent = outCount;
    document.getElementById("countSelesaiText").textContent = doneCount;

    document.getElementById("fCountAll").textContent = this.izinList.length;
    document.getElementById("fCountOut").textContent = outCount;
    document.getElementById("fCountWait").textContent = waitCount;
    document.getElementById("fCountDone").textContent = doneCount;
  },

  setFilter(filterKey) {
    this.activeFilter = filterKey;
    document.querySelectorAll("#monitoringFilterTabs .mon-tab").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.filter === filterKey);
    });
    this.renderMonitoringList();
  },

  calcMinutesOut(waktuKeluar) {
    const parts = String(waktuKeluar || "").split(":").map(Number);
    if (parts.length < 2 || isNaN(parts[0])) return 0;
    const now = new Date();
    const outDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parts[0], parts[1], parts[2] || 0);
    return Math.max(0, Math.floor((now - outDate) / 60000));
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

    const filtered = this.activeFilter === "all"
      ? sorted
      : sorted.filter(i => i.status_izin === this.activeFilter);

    if (filtered.length === 0) {
      container.innerHTML = `<div class="monitoring-empty">Tidak ada data izin pada kategori ini.</div>`;
      return;
    }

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
          ? `<span class="mon-duration-tag">• ${this.calcMinutesOut(item.waktu_keluar)} mnt di luar</span>`
          : "";

        timeInfo = `<div class="mon-timestamps"><span>${keluarTxt}</span><span>${kembaliTxt}</span>${durasiHtml}</div>`;

        if (st === "disetujui") {
          actionBtn = `<button type="button" class="btn-mon-manual" onclick="PosSecurityApp.manualRecord('${this.escapeHtml(item.id_izin)}', 'keluar')">Catat Keluar</button>`;
        } else if (st === "sedang_keluar") {
          actionBtn = `<button type="button" class="btn-mon-manual" onclick="PosSecurityApp.manualRecord('${this.escapeHtml(item.id_izin)}', 'kembali')">Catat Kembali</button>`;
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
     3. PROSES SCAN QR & MANUAL FALLBACK (0ms STUDENT LOOKUP + 1x ROUND-TRIP)
     ======================================================================== */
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

    const badgeEl = document.getElementById("scanBadge");
    badgeEl.textContent = "MEMPROSES QR";
    badgeEl.className = "scan-badge-top badge-pulang";

    const alertEl = document.getElementById("scanStatusAlert");
    alertEl.textContent = "⏳ Memeriksa izin siswa...";
    alertEl.className = "scan-status-alert status-warn";

    const cleanId = String(rawQr || "").trim();
    const cachedStudent = this.getCachedStudent(cleanId);
    const knownIzin = this.izinList.find(i => String(i.id_siswa || "").trim() === cleanId);

    const displayName = cachedStudent?.name || knownIzin?.nama_siswa || `ID: ${cleanId}`;
    const displayClass = cachedStudent?.kelas || knownIzin?.kelas_siswa || "Memeriksa data...";

    document.getElementById("scanStudentName").textContent = displayName;
    document.getElementById("scanStudentClass").textContent = displayClass;
    document.getElementById("scanTimeDigital").textContent = new Date().toTimeString().slice(0, 8);
    document.getElementById("scanSubNote").textContent = "Menghubungi server...";

    this.applyStudentPhotoToScanCard(cleanId, displayName);
  },

  async handleQrScan(rawQr) {
    if (this.isScanning) return;
    this.isScanning = true;

    const cleanQr = String(rawQr || "").trim();
    this.renderScanningPending(cleanQr);

    const petugas = this.activeOfficer?.nama_security || "Pos Security";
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
            alert: "VALID — SILAKAN PULANG",
            student: item,
            rawId: cleanQr,
            time: item?.waktu_keputusan || new Date().toTimeString().slice(0, 8),
            note: `Disetujui oleh ${item?.diproses_oleh || "Piket"}. Tidak mencatat waktu tambahan di pos.`,
            canUndo: false
          });
        } else if (result.aksi_tercatat === "keluar") {
          this.renderScanResult({
            type: "ok",
            badge: "KELUAR & KEMBALI",
            alert: "✓ TERCATAT KELUAR SEKOLAH",
            student: item,
            rawId: cleanQr,
            time: item?.waktu_keluar,
            note: `Dicatat oleh ${petugas} • Alasan: ${item?.alasan_izin || "-"}`,
            canUndo: true,
            idIzin: item?.id_izin
          });
        } else if (result.aksi_tercatat === "kembali") {
          this.renderScanResult({
            type: "ok",
            badge: "KELUAR & KEMBALI",
            alert: "✓ TERCATAT KEMBALI KE SEKOLAH",
            student: item,
            rawId: cleanQr,
            time: item?.waktu_kembali,
            note: `Keluar pukul ${item?.waktu_keluar || "-"} • Dicatat kembali oleh ${petugas}`,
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
        this.renderScanResult({
          type: result.code === "COOLDOWN_1_MIN" ? "warn" : "err",
          badge: result.code === "COOLDOWN_1_MIN" ? "JEDA PENGAMAN 1 MENIT" : "SCAN DITOLAK",
          alert: result.code === "COOLDOWN_1_MIN" ? "⏳ SUDAH TERCATAT KELUAR" : "✕ TIDAK DIIZINKAN",
          student: fallbackStudent,
          rawId: cleanQr,
          time: new Date().toTimeString().slice(0, 8),
          note: result.message || "Izin tidak valid.",
          canUndo: false
        });
      }
    } catch (err) {
      this.flashBody("flash-error");
      this.resetToIdle();
      this.showToast("Gagal terhubung ke server: " + err.message, "error");
    } finally {
      this.isScanning = false;
      document.getElementById("qrScanInput")?.focus();
    }
  },

  async manualRecord(idIzin, aksi) {
    const petugas = this.activeOfficer?.nama_security || "Pos Security";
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
      this.showToast(err.message, "error");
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
          dicatat_oleh: this.activeOfficer?.nama_security || "Pos Security"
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

  renderScanResult({ type, badge, alert, student, rawId, time, note, canUndo, idIzin }) {
    document.getElementById("idleBox").style.display = "none";
    document.getElementById("scanResultBox").style.display = "flex";

    const badgeEl = document.getElementById("scanBadge");
    badgeEl.textContent = badge;
    badgeEl.className = "scan-badge-top " + (type === "pulang" ? "badge-pulang" : (type === "ok" ? "badge-kembali" : "badge-error"));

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
    document.getElementById("scanSubNote").textContent = note || "";

    this.applyStudentPhotoToScanCard(idSiswa, displayName);

    // Undo button 10 detik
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


document.addEventListener("DOMContentLoaded", () => PosSecurityApp.init());
