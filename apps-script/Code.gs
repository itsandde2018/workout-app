/**
 * Google Apps Script สำหรับซิงก์ประวัติการฝึกจาก Workout PWA ลงแท็บ "ประวัติการฝึก"
 * วิธีติดตั้ง:
 * 1. เปิด Google Sheet -> เมนู ส่วนขยาย (Extensions) -> Apps Script
 * 2. ลบโค้ดเดิมทั้งหมด แล้ววางโค้ดนี้แทน -> กดบันทึก (Ctrl+S)
 * 3. กดปุ่ม "ทำให้ใช้งานได้" (Deploy) -> "การทำให้ใช้งานได้รายการใหม่" (New deployment)
 * 4. เลือกประเภท "เว็บแอป" (Web app)
 *    - ดำเนินการในฐานะ (Execute as): ฉัน (Me)
 *    - ผู้ที่มีสิทธิ์เข้าถึง (Who has access): ทุกคน (Anyone)
 * 5. กด "ทำให้ใช้งานได้" -> อนุญาตสิทธิ์ -> คัดลอก URL ไปวางในหน้า "ตั้งค่า" ของแอพ
 */

const SHEET_NAME = "ประวัติการฝึก";
const HEADERS = [
  "Session ID",
  "วันที่",
  "เวลาเริ่ม",
  "เวลาจบ",
  "ระยะเวลา (นาที)",
  "วันฝึก",
  "ท่าฝึก",
  "เซ็ตที่",
  "น้ำหนัก (กก.)",
  "จำนวนครั้ง",
  "ปริมาณ (กก.)",
];

function getHistorySheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  } else if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || "ping";
    const sheet = getHistorySheet_();
    const lastRow = sheet.getLastRow();

    if (action === "ping") {
      return jsonOut_({
        ok: true,
        sheet: SHEET_NAME,
        rows: Math.max(0, lastRow - 1),
      });
    }

    if (action === "list") {
      if (lastRow <= 1) return jsonOut_({ ok: true, sessions: [] });
      const values = sheet.getRange(2, 1, lastRow - 1, 11).getValues();
      const map = {};
      for (let i = 0; i < values.length; i++) {
        const r = values[i];
        const sid = String(r[0] || "").trim();
        if (!sid) continue;
        if (!map[sid]) {
          const ts = Number(sid) || Date.now();
          const durMin = Number(r[4]) || 0;
          map[sid] = {
            id: Number(sid) || sid,
            dayId: "",
            dayName: String(r[5] || ""),
            start: ts - durMin * 60000,
            end: ts,
            synced: true,
            _exMap: {},
            exercises: [],
          };
        }
        const sess = map[sid];
        const exName = String(r[6] || "");
        if (!sess._exMap[exName]) {
          const exObj = { name: exName, sets: [] };
          sess._exMap[exName] = exObj;
          sess.exercises.push(exObj);
        }
        sess._exMap[exName].sets.push({
          w: r[8] === "" ? "" : String(r[8]),
          r: Number(r[9]) || 0,
          done: true,
        });
      }
      const sessions = Object.keys(map)
        .map(function (k) {
          const s = map[k];
          delete s._exMap;
          return s;
        })
        .sort(function (a, b) {
          return Number(a.end) - Number(b.end);
        });
      return jsonOut_({ ok: true, sessions: sessions });
    }

    return jsonOut_({ ok: false, error: "Unknown action" });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) || "{}";
    const body = JSON.parse(raw);
    const sessions = Array.isArray(body.sessions)
      ? body.sessions
      : body.session
      ? [body.session]
      : [];

    if (!sessions.length) {
      return jsonOut_({ ok: true, syncedIds: [], addedRows: 0 });
    }

    const sheet = getHistorySheet_();
    const lastRow = sheet.getLastRow();
    const existingIds = {};
    if (lastRow > 1) {
      const colA = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < colA.length; i++) {
        const v = String(colA[i][0] || "").trim();
        if (v) existingIds[v] = true;
      }
    }

    const tz = Session.getScriptTimeZone() || "Asia/Bangkok";
    const rowsToAdd = [];
    const syncedIds = [];

    for (let sIdx = 0; sIdx < sessions.length; sIdx++) {
      const s = sessions[sIdx];
      const sid = String(s.id);
      syncedIds.push(sid);
      if (existingIds[sid]) continue; // ป้องกันบันทึกซ้ำ

      const startDate = new Date(s.start || s.end || Date.now());
      const endDate = new Date(s.end || s.start || Date.now());
      const dateStr = Utilities.formatDate(startDate, tz, "yyyy-MM-dd");
      const startStr = Utilities.formatDate(startDate, tz, "HH:mm");
      const endStr = Utilities.formatDate(endDate, tz, "HH:mm");
      const durMin = Math.max(1, Math.round((endDate - startDate) / 60000));

      const exercises = s.exercises || [];
      for (let eIdx = 0; eIdx < exercises.length; eIdx++) {
        const ex = exercises[eIdx];
        const doneSets = (ex.sets || []).filter(function (x) {
          return x && x.done;
        });
        for (let k = 0; k < doneSets.length; k++) {
          const set = doneSets[k];
          const w = parseFloat(String(set.w || 0).replace(",", ".")) || 0;
          const r = parseFloat(String(set.r || 0).replace(",", ".")) || 0;
          rowsToAdd.push([
            sid,
            dateStr,
            startStr,
            endStr,
            durMin,
            s.dayName || "",
            ex.name || "",
            k + 1,
            w,
            r,
            Math.round(w * r * 10) / 10,
          ]);
        }
      }
    }

    if (rowsToAdd.length) {
      sheet
        .getRange(sheet.getLastRow() + 1, 1, rowsToAdd.length, HEADERS.length)
        .setValues(rowsToAdd);
    }

    return jsonOut_({
      ok: true,
      syncedIds: syncedIds,
      addedRows: rowsToAdd.length,
    });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}
