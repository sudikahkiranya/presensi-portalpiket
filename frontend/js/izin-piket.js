/* ==========================================================================
   ENGINE APPROVAL & GERBANG IZIN KELUAR SISWA (PORTAL PIKET)
   ========================================================================== */
const IzinPiketEngine = {
  items: [],
  activeTab: "menunggu_persetujuan",
  isLoading: false,
  processingIds: new Set(),

  openModal() {
    const modal = document.getElementById("izinModal");
    if (!modal) return;
    document.body.classList.add("modal-open");
    modal.classList.add("active");
    this.load(true);
  },

  closeModal() {
    const modal = document.getElementById("izinModal");
    if (modal) modal.classList.remove("active");
    document.body.classList.remove("modal-open");
  },

  setTab(tabKey) {
    this.activeTab = tabKey;
    document.querySelectorAll("#izinTabsBar .izin-tab-btn").forEach(btn => {
      btn.classList.toggle("is-active", btn.dataset.tab === tabKey);
    });
    this.renderList();
  },

  getPetugasName() {
    try {
      const user = JSON.parse(localStorage.getItem("piket_user") || "null");
      return (user && (user.nama || user.username)) || "Petugas Piket";
    } catch (e) {
      return "Petugas Piket";
    }
  },

  getTargetDate() {
    if (typeof getSelectedAttendanceDate === "function") {
      return getSelectedAttendanceDate();
    }
    return new Date().toISOString().split("T")[0];
  },

  formatKelasLabel(kelasRaw) {
    if (typeof formatNamaKelas === "function") {
      return formatNamaKelas(kelasRaw, "");
    }
    return kelasRaw || "-";
  },

  escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  },

  syncJamPulangToDashboard(izinItem, jamPulangServer) {
    if (!izinItem || !Array.isArray(window.dataSiswa)) return;

    const targetId = String(izinItem.id_siswa || izinItem.nis || izinItem.nisn || "").trim();
    const targetNama = String(izinItem.nama_siswa || "").trim().toLowerCase();

    const siswaRow = window.dataSiswa.find(s => {
      const sId = String(s.idSiswa || s.id_siswa || s.nis || s.nisn || "").trim();
      if (targetId && sId) return sId === targetId;
      return targetNama && String(s.nama || "").trim().toLowerCase() === targetNama;
    });

    if (siswaRow) {
      const now = new Date();
      const fallbackJam = now.toTimeString().slice(0, 5); // HH:mm
      const cleanJam = jamPulangServer ? String(jamPulangServer).trim().slice(0, 5) : fallbackJam;

      siswaRow.jamPulang = cleanJam;
      siswaRow.statusPulang = "Pulang";

      // Gabung keterangan secara bersih jika sebelumnya ada Dispensasi
      const existingKet = String(siswaRow.keterangan || "").trim();
      const ketParts = existingKet
        ? existingKet.split("|").map(k => k.trim()).filter(k => k && k.toLowerCase() !== "izin pulang")
        : [];
      ketParts.push("Izin Pulang");
      siswaRow.keterangan = ketParts.join(" | ");

      if (typeof applyFilter === "function") {
        applyFilter.keepPage = true;
        applyFilter();
      }
    }
  },

  async load(showSpinner = false) {
    if (this.isLoading) return;
    this.isLoading = true;

    const listEl = document.getElementById("izinQueueList");
    const tanggal = this.getTargetDate();

    if (showSpinner && listEl) {
      listEl.innerHTML = `
        <div class="izin-empty-box">
          <div class="dots"><span></span><span></span><span></span></div>
          <div style="margin-top:8px;">Memuat data izin keluar...</div>
        </div>
      `;
    }

    try {
      const url = `${API_URL}?action=getAntreanIzinPiket&tanggal_izin=${encodeURIComponent(tanggal)}`;
      const res = await fetch(url);
      const result = await res.json();

      if (!result || result.success !== true) {
        throw new Error(result?.message || "Gagal mengambil data antrean izin.");
      }

      this.items = Array.isArray(result.data) ? result.data : [];
      this.updateCounters();
      this.renderList();
    } catch (err) {
      console.error("[IzinPiket] Gagal memuat antrean:", err);
      if (showSpinner && listEl) {
        listEl.innerHTML = `<div class="izin-empty-box is-error">Gagal memuat data izin: ${this.escapeHtml(err.message)}</div>`;
      }
    } finally {
      this.isLoading = false;
    }
  },

  updateCounters() {
    const pendingCount = this.items.filter(i => i.status_izin === "menunggu_persetujuan").length;
    const activeCount = this.items.filter(i => i.status_izin === "disetujui" || i.status_izin === "sedang_keluar").length;
    const allCount = this.items.length;

    const badgeEl = document.getElementById("izinPendingBadge");
    if (badgeEl) {
      if (pendingCount > 0) {
        badgeEl.textContent = pendingCount > 99 ? "99+" : String(pendingCount);
        badgeEl.style.display = "inline-flex";
      } else {
        badgeEl.textContent = "0";
        badgeEl.style.display = "none";
      }
    }

    const elPending = document.getElementById("tabCountPending");
    const elActive = document.getElementById("tabCountActive");
    const elAll = document.getElementById("tabCountAll");
    if (elPending) elPending.textContent = pendingCount;
    if (elActive) elActive.textContent = activeCount;
    if (elAll) elAll.textContent = allCount;
  },

  getFilteredItems() {
    if (this.activeTab === "menunggu_persetujuan") {
      return this.items.filter(i => i.status_izin === "menunggu_persetujuan");
    }
    if (this.activeTab === "aktif_keluar") {
      return this.items.filter(i => i.status_izin === "disetujui" || i.status_izin === "sedang_keluar");
    }
    return this.items;
  },

  renderStatusPill(status) {
    const map = {
      menunggu_persetujuan: { label: "Menunggu Persetujuan", cls: "is-pending" },
      disetujui: { label: "Disetujui (Belum Keluar)", cls: "is-approved" },
      sedang_keluar: { label: "Sedang di Luar", cls: "is-out" },
      selesai: { label: "Selesai", cls: "is-done" },
      ditolak: { label: "Ditolak", cls: "is-rejected" }
    };
    const info = map[status] || { label: status || "-", cls: "" };
    return `<span class="izin-status-pill ${info.cls}">${info.label}</span>`;
  },

  renderModeBadge(mode) {
    if (mode === "langsung_pulang") {
      return `<span class="izin-mode-badge is-pulang">Pulang Lebih Awal</span>`;
    }
    return `<span class="izin-mode-badge is-kembali">Keluar & Kembali</span>`;
  },

  renderList() {
    const listEl = document.getElementById("izinQueueList");
    if (!listEl) return;

    const filtered = this.getFilteredItems();

    if (filtered.length === 0) {
      const emptyMsg = {
        menunggu_persetujuan: "Tidak ada pengajuan izin yang menunggu persetujuan.",
        aktif_keluar: "Tidak ada siswa yang sedang berada di luar sekolah.",
        semua: "Belum ada pengajuan izin keluar pada tanggal ini."
      };
      listEl.innerHTML = `<div class="izin-empty-box">${emptyMsg[this.activeTab] || "Data kosong."}</div>`;
      return;
    }

    listEl.innerHTML = filtered.map(item => {
      const id = this.escapeHtml(item.id_izin);
      const isBusy = this.processingIds.has(item.id_izin);
      const nama = this.escapeHtml(item.nama_siswa || "-");
      const kelas = this.escapeHtml(this.formatKelasLabel(item.kelas_siswa));
      const alasan = this.escapeHtml(item.alasan_izin || "-");
      const jamAjukan = this.escapeHtml(item.waktu_pengajuan || "-");
      const catatanExisting = this.escapeHtml(item.catatan_piket || "");

      let actionAreaHtml = "";

      if (item.status_izin === "menunggu_persetujuan") {
        actionAreaHtml = `
          <div class="izin-approval-box">
            <input type="text" id="catatan_${id}" class="filter-input-text izin-note-input" placeholder="Catatan piket (opsional saat setujui, wajib saat tolak)..." ${isBusy ? "disabled" : ""}>
            <div class="izin-action-btns">
              <button type="button" class="btn-izin-reject" onclick="IzinPiketEngine.submitApproval('${id}', 'reject')" ${isBusy ? "disabled" : ""}>Tolak</button>
              <button type="button" class="btn-izin-approve" onclick="IzinPiketEngine.submitApproval('${id}', 'approve')" ${isBusy ? "disabled" : ""}>
                ${item.mode_izin === "langsung_pulang" ? "Setujui & Pulangkan" : "Setujui Keluar"}
              </button>
            </div>
          </div>
        `;
      } else if (item.status_izin === "disetujui" && item.mode_izin === "keluar_kembali") {
        actionAreaHtml = `
          <div class="izin-gate-bar">
            <span class="izin-gate-hint">Belum scan keluar di gerbang? Catat manual:</span>
            <button type="button" class="btn-izin-gate" onclick="IzinPiketEngine.submitGerbang('${id}', 'keluar')" ${isBusy ? "disabled" : ""}>
              Catat Jam Keluar Sekarang
            </button>
          </div>
        `;
      } else if (item.status_izin === "sedang_keluar" && item.mode_izin === "keluar_kembali") {
        actionAreaHtml = `
          <div class="izin-gate-bar">
            <span class="izin-gate-hint">Keluar pukul <strong>${this.escapeHtml(item.waktu_keluar || "-")}</strong> • Belum scan kembali?</span>
            <button type="button" class="btn-izin-gate is-return" onclick="IzinPiketEngine.submitGerbang('${id}', 'kembali')" ${isBusy ? "disabled" : ""}>
              Catat Jam Kembali Sekarang
            </button>
          </div>
        `;
      }

      let metaLogs = [];
      if (item.diproses_oleh) metaLogs.push(`Diproses: <strong>${this.escapeHtml(item.diproses_oleh)}</strong> (${this.escapeHtml(item.waktu_keputusan || "-")})`);
      if (item.waktu_keluar) metaLogs.push(`Keluar: <strong>${this.escapeHtml(item.waktu_keluar)}</strong>`);
      if (item.waktu_kembali) metaLogs.push(`Kembali: <strong>${this.escapeHtml(item.waktu_kembali)}</strong>`);

      return `
        <div class="izin-card">
          <div class="izin-card-top">
            <div>
              <div class="izin-student-name">${nama} <span class="izin-student-class">• ${kelas}</span></div>
              <div class="izin-time-sub">Diajukan pukul ${jamAjukan}</div>
            </div>
            <div class="izin-badges-group">
              ${this.renderModeBadge(item.mode_izin)}
              ${this.renderStatusPill(item.status_izin)}
            </div>
          </div>

          <div class="izin-reason-box">
            <strong>Alasan:</strong> ${alasan}
            ${catatanExisting ? `<div class="izin-piket-note">Catatan Piket: ${catatanExisting}</div>` : ""}
          </div>

          ${metaLogs.length > 0 ? `<div class="izin-meta-log">${metaLogs.join(" &nbsp;•&nbsp; ")}</div>` : ""}

          ${actionAreaHtml}
        </div>
      `;
    }).join("");
  },

  async submitApproval(idIzin, keputusan) {
    if (this.processingIds.has(idIzin)) return;

    const targetItem = this.items.find(i => String(i.id_izin) === String(idIzin));
    const noteInput = document.getElementById(`catatan_${idIzin}`);
    const catatanPiket = noteInput ? noteInput.value.trim() : "";

    if (keputusan === "reject" && !catatanPiket) {
      showToast("Isi alasan penolakan pada kolom catatan piket terlebih dahulu.", "error");
      if (noteInput) noteInput.focus();
      return;
    }

    // Cari data siswa di tabel dashboard untuk ambil rowIndex & idSiswa akurat
    let matchedSiswa = null;
    if (targetItem && Array.isArray(window.dataSiswa)) {
      const tId = String(targetItem.id_siswa || targetItem.nis || targetItem.nisn || "").trim();
      const tNama = String(targetItem.nama_siswa || "").trim().toLowerCase();
      matchedSiswa = window.dataSiswa.find(s => {
        const sId = String(s.idSiswa || s.id_siswa || s.nis || s.nisn || "").trim();
        if (tId && sId) return sId === tId;
        return tNama && String(s.nama || "").trim().toLowerCase() === tNama;
      });
    }

    this.processingIds.add(idIzin);
    this.renderList();
    if (typeof showLoading === "function") {
      showLoading(keputusan === "approve" ? "Menyetujui pengajuan izin..." : "Menolak pengajuan izin...");
    }

    try {
      const response = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "prosesApprovalIzin",
          id_izin: idIzin,
          keputusan: keputusan,
          diproses_oleh: this.getPetugasName(),
          catatan_piket: catatanPiket,
          row_index: matchedSiswa?.rowIndex || "",
          id_siswa: targetItem?.id_siswa || matchedSiswa?.idSiswa || matchedSiswa?.id_siswa || ""
        })
      });

      const result = await response.json();
      if (!result || result.success !== true) {
        throw new Error(result?.message || "Gagal memproses persetujuan izin.");
      }

      const isLangsungPulang = keputusan === "approve" && targetItem?.mode_izin === "langsung_pulang";

      if (isLangsungPulang) {
        this.syncJamPulangToDashboard(targetItem, result.jam_pulang);
        showToast(
          `Izin disetujui. Jam pulang (${result.jam_pulang || "-"}) otomatis tercatat.`,
          "success"
        );
      } else {
        showToast(
          keputusan === "approve" ? "Pengajuan izin berhasil disetujui." : "Pengajuan izin telah ditolak.",
          "success"
        );
      }

      this.processingIds.delete(idIzin);
      await this.load(false);
    } catch (err) {
      this.processingIds.delete(idIzin);
      this.renderList();
      showToast(err.message || "Terjadi kesalahan saat memproses izin.", "error");
    } finally {
      if (typeof hideLoading === "function") hideLoading();
    }
  },

async submitGerbang(idIzin, aksi) {
    if (this.processingIds.has(idIzin)) return;

    this.processingIds.add(idIzin);
    this.renderList();
    if (typeof showLoading === "function") {
      showLoading(aksi === "keluar" ? "Mencatat jam keluar siswa..." : "Mencatat jam kembali siswa...");
    }

    try {
      const response = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "catatGerbangIzin",
          id_izin: idIzin,
          dicatat_oleh: `Piket - ${this.getPetugasName()}`,
          aksi: aksi,
          manual_fallback: true
        })
      });

      const result = await response.json();
      if (!result || result.success !== true) {
        throw new Error(result?.message || "Gagal mencatat waktu gerbang.");
      }

      showToast(
        aksi === "keluar" ? "Jam keluar siswa berhasil dicatat." : "Jam kembali siswa berhasil dicatat.",
        "success"
      );

      this.processingIds.delete(idIzin);
      await this.load(false);
    } catch (err) {
      this.processingIds.delete(idIzin);
      this.renderList();
      showToast(err.message || "Gagal mencatat waktu gerbang.", "error");
    } finally {
      if (typeof hideLoading === "function") hideLoading();
    }
  }
};