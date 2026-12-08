
const express = require("express");

const verifyToken = require("../middleware/authMiddleware");
const allowRoles = require("../middleware/roleMiddleware");

const {
  getFaceStatus,
  deleteFace,
  enrollFace,
  faceAttendance,
} = require("../controllers/faceController");

const router = express.Router();

// ========================================
// TEST FACE ROUTE
// ========================================
router.get("/test", (req, res) => {
  res.json({
    success: true,
    message: "Face route aktif",
  });
});

// ========================================
// STATUS PENDAFTARAN WAJAH
// ADMIN
// ========================================
router.get(
  "/students/:id/status",
  verifyToken,
  allowRoles("admin"),
  getFaceStatus
);

// ========================================
// PENDAFTARAN WAJAH SISWA
// ADMIN
// ========================================
router.post(
  "/students/:id/enroll",
  verifyToken,
  allowRoles("admin"),
  enrollFace
);

// ========================================
// HAPUS DATA WAJAH SISWA
// ADMIN
// ========================================
router.delete(
  "/students/:id",
  verifyToken,
  allowRoles("admin"),
  deleteFace
);

// ========================================
// ABSENSI WAJAH
// ADMIN DAN GURU
// ========================================
router.post(
  "/attendance",
  verifyToken,
  allowRoles("admin", "guru"),
  faceAttendance
);

module.exports = router;
