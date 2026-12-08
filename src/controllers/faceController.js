
const pool = require("../config/database");
const axios = require("axios");

const {
  encryptEmbedding,
  decryptEmbedding,
} = require("../utils/crypto");

const {
  getCurrentDateTime,
  getAttendanceStatus,
} = require("../utils/attendanceTime");

const FACE_SERVICE_URL = "http://127.0.0.1:8001";
const FACE_THRESHOLD = 0.45;

const validId = (value) =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0;

// ========================================
// COSINE SIMILARITY
// ========================================

const cosineSimilarity = (a, b) => {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (normA === 0 || normB === 0) {
    return 0;
  }

  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
};

// ========================================
// GET STATUS PENDAFTARAN WAJAH
// ========================================

const getFaceStatus = async (req, res) => {
  try {
    if (!validId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: "ID siswa tidak valid.",
      });
    }

    const [rows] = await pool.execute(
      `
      SELECT
        s.id,
        s.nama,
        CASE
          WHEN fp.id IS NULL THEN 0
          ELSE 1
        END AS wajah_terdaftar,
        fp.model_version,
        fp.registered_at
      FROM students s
      LEFT JOIN student_face_profiles fp
        ON fp.student_id = s.id
      WHERE s.id = ?
      LIMIT 1
      `,
      [req.params.id]
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        message: "Siswa tidak ditemukan.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Status wajah berhasil diambil.",
      data: rows[0],
    });
  } catch (error) {
    console.error("Get face status:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal membaca status wajah.",
    });
  }
};

// ========================================
// DELETE PROFIL WAJAH
// ========================================

const deleteFace = async (req, res) => {
  try {
    const { id } = req.params;

    if (!validId(id)) {
      return res.status(400).json({
        success: false,
        message: "ID siswa tidak valid.",
      });
    }

    const [students] = await pool.execute(
      `
      SELECT id
      FROM students
      WHERE id = ?
      LIMIT 1
      `,
      [id]
    );

    if (!students.length) {
      return res.status(404).json({
        success: false,
        message: "Siswa tidak ditemukan.",
      });
    }

    const [result] = await pool.execute(
      `
      DELETE FROM student_face_profiles
      WHERE student_id = ?
      `,
      [id]
    );

    return res.status(200).json({
      success: true,
      message: result.affectedRows
        ? "Profil wajah berhasil dihapus."
        : "Tidak ada profil wajah yang perlu dihapus.",
      data: {
        wajah_terdaftar: false,
      },
    });
  } catch (error) {
    console.error("Delete face:", error);

    return res.status(500).json({
      success: false,
      message: "Gagal menghapus profil wajah.",
    });
  }
};

// ========================================
// POST PENDAFTARAN WAJAH
// ========================================

const enrollFace = async (req, res) => {
  try {
    const { id } = req.params;
    const { image } = req.body;

    if (!validId(id)) {
      return res.status(400).json({
        success: false,
        message: "ID siswa tidak valid.",
      });
    }

    if (!image) {
      return res.status(400).json({
        success: false,
        message: "Gambar wajah wajib dikirim.",
      });
    }

    const [students] = await pool.execute(
      `
      SELECT id, nama
      FROM students
      WHERE id = ?
      LIMIT 1
      `,
      [id]
    );

    if (!students.length) {
      return res.status(404).json({
        success: false,
        message: "Siswa tidak ditemukan.",
      });
    }

    const response = await axios.post(
      `${FACE_SERVICE_URL}/analyze`,
      { image },
      { timeout: 30000 }
    );

    if (!response.data?.success || !response.data?.data?.embedding) {
      return res.status(422).json({
        success: false,
        message: response.data?.message || "Wajah gagal dianalisis.",
      });
    }

    const embedding = response.data.data.embedding;
    const modelVersion = response.data.data.model_version;

    const encrypted = encryptEmbedding(embedding);

    await pool.execute(
      `
      DELETE FROM student_face_profiles
      WHERE student_id = ?
      `,
      [id]
    );

    await pool.execute(
      `
      INSERT INTO student_face_profiles
      (
        student_id,
        embedding_encrypted,
        model_version,
        consent_recorded_at
      )
      VALUES (?, ?, ?, NOW())
      `,
      [id, encrypted, modelVersion]
    );

    return res.status(201).json({
      success: true,
      message: "Profil wajah berhasil didaftarkan.",
      data: {
        student_id: Number(id),
        wajah_terdaftar: true,
        model_version: modelVersion,
        registered_at: new Date(),
      },
    });
  } catch (error) {
    console.error("Enroll face error:", error);

    if (error.code === "ECONNREFUSED" || error.code === "ECONNABORTED") {
      return res.status(503).json({
        success: false,
        message: "Layanan Face Recognition tidak dapat dihubungi.",
      });
    }

    if (error.response) {
      return res.status(422).json({
        success: false,
        message:
          error.response.data?.message ||
          "Gagal menganalisis wajah.",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Gagal mendaftarkan wajah.",
    });
  }
};

// ========================================
// POST ABSENSI WAJAH OTOMATIS
// ========================================

const faceAttendance = async (req, res) => {
  try {
    const { image } = req.body;

    // 1. VALIDASI GAMBAR

    if (!image) {
      return res.status(400).json({
        success: false,
        message: "Gambar wajah wajib dikirim.",
      });
    }

    // 2. ANALYZE WAJAH DARI FASTAPI

    let faceResponse;

    try {
      faceResponse = await axios.post(
        `${FACE_SERVICE_URL}/analyze`,
        { image },
        { timeout: 30000 }
      );
    } catch (error) {
      console.error("Face service error:", error.message);

      if (error.code === "ECONNREFUSED" || error.code === "ECONNABORTED") {
        return res.status(503).json({
          success: false,
          message: "Layanan Face Recognition sedang tidak tersedia.",
        });
      }

      if (error.response) {
        return res.status(422).json({
          success: false,
          message:
            error.response.data?.message ||
            "Gagal mendeteksi wajah.",
        });
      }

      throw error;
    }

    if (!faceResponse.data?.success) {
      return res.status(422).json({
        success: false,
        message:
          faceResponse.data?.message ||
          "Wajah tidak terdeteksi. Posisikan wajah di depan kamera.",
      });
    }

    const inputEmbedding = faceResponse.data?.data?.embedding;

    if (!Array.isArray(inputEmbedding) || inputEmbedding.length === 0) {
      return res.status(422).json({
        success: false,
        message: "Data fitur wajah tidak valid.",
      });
    }

    // 3. AMBIL PROFIL WAJAH SISWA

    const [profiles] = await pool.execute(
      `
      SELECT
        fp.student_id,
        fp.embedding_encrypted,
        s.nis,
        s.nama,
        s.kelas_id,
        c.nama_kelas
      FROM student_face_profiles fp
      INNER JOIN students s
        ON fp.student_id = s.id
      INNER JOIN classes c
        ON s.kelas_id = c.id
      `
    );

    if (profiles.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Belum ada data wajah siswa yang terdaftar.",
      });
    }

    // 4. CARI KECocokan WAJAH

    let bestMatch = null;
    let highestScore = 0;

    for (const profile of profiles) {
      let storedEmbedding;

      try {
        storedEmbedding = decryptEmbedding(
          profile.embedding_encrypted
        );
      } catch (error) {
        console.error(
          `Gagal membaca embedding siswa ${profile.student_id}:`,
          error
        );

        continue;
      }

      const score = cosineSimilarity(
        inputEmbedding,
        storedEmbedding
      );

      if (score > highestScore) {
        highestScore = score;
        bestMatch = profile;
      }
    }

    // 5. VERIFIKASI THRESHOLD

    if (!bestMatch || highestScore < FACE_THRESHOLD) {
      return res.status(401).json({
        success: false,
        message: "Wajah tidak dikenali. Silakan coba kembali.",
        data: {
          similarity: Number(highestScore.toFixed(4)),
          threshold: FACE_THRESHOLD,
        },
      });
    }

    // 6. AMBIL WAKTU SERVER

    const { tanggal, jam } = getCurrentDateTime();

    // 7. CEK ABSENSI GANDA

    const [existing] = await pool.execute(
      `
      SELECT id
      FROM attendance
      WHERE student_id = ?
        AND tanggal = ?
        AND subject_id IS NULL
      LIMIT 1
      `,
      [bestMatch.student_id, tanggal]
    );

    if (existing.length > 0) {
      return res.status(409).json({
        success: false,
        message: "Siswa sudah melakukan absensi hari ini.",
        data: {
          student: {
            id: bestMatch.student_id,
            nis: bestMatch.nis,
            nama: bestMatch.nama,
            nama_kelas: bestMatch.nama_kelas,
          },
          similarity: Number(highestScore.toFixed(4)),
        },
      });
    }

    // 8. AMBIL PENGATURAN SEKOLAH

    const [settings] = await pool.execute(
      `
      SELECT
        jam_masuk,
        batas_terlambat
      FROM settings
      ORDER BY id ASC
      LIMIT 1
      `
    );

    if (!settings.length) {
      return res.status(400).json({
        success: false,
        message: "Pengaturan sekolah belum tersedia.",
      });
    }

    const status = getAttendanceStatus(
      jam,
      settings[0].jam_masuk,
      settings[0].batas_terlambat
    );

    // 9. SIMPAN ABSENSI

    const [result] = await pool.execute(
      `
      INSERT INTO attendance
      (
        student_id,
        subject_id,
        tanggal,
        jam,
        status,
        keterangan,
        scanned_by
      )
      VALUES (?, NULL, ?, ?, ?, NULL, ?)
      `,
      [
        bestMatch.student_id,
        tanggal,
        jam,
        status,
        req.user.id,
      ]
    );

    // 10. RESPONS BERHASIL

    return res.status(201).json({
      success: true,
      message: "Absensi wajah berhasil disimpan.",
      data: {
        student: {
          id: bestMatch.student_id,
          nis: bestMatch.nis,
          nama: bestMatch.nama,
          nama_kelas: bestMatch.nama_kelas,
        },
        attendance: {
          id: result.insertId,
          tanggal,
          jam,
          status,
        },
        verification: {
          similarity: Number(highestScore.toFixed(4)),
          threshold: FACE_THRESHOLD,
        },
      },
    });

  } catch (error) {
    console.error("Face attendance error:", error);

    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        success: false,
        message: "Absensi siswa sudah tercatat hari ini.",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Terjadi kesalahan saat menyimpan absensi wajah.",
    });
  }
};

// ========================================
// EXPORT CONTROLLER
// ========================================

module.exports = {
  getFaceStatus,
  deleteFace,
  enrollFace,
  faceAttendance,
};
