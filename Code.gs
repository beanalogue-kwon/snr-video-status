/**
 * SNR Video Status API
 * S&R Lab 영상 제작 현황 대시보드용 JSON API (Google Apps Script 웹앱)
 *
 * 데이터 원천
 *  1) Pickle_Shorts_Queue (input / processed / output) 스캔
 *  2) 선택: Pickle_Shorts_Queue/pipeline_status.json (있으면 우선 반영)
 *  3) SNR_Publications_DB 시트 (논문 쇼츠 유튜브 링크·제목)
 *
 * GET /exec -> JSON / GET /exec?callback=fn -> JSONP / GET /exec?refresh=1 -> 캐시 무시
 */

var CFG = {
  queueFolderId: '1MgiGXeOTHFL1SyFffqka628Uy8wQAEhF',
  inputId: '1ycQK4ih21oGqcq4csd87fOFnDCfa2lXp',
  processedId: '1bNTV1y003w05WqCZM6iRcwYOcTfXP-9e',
  outputId: '1WLJUCYyZfMx5riOpxDaUHhhjys-sfvO',
  statusFileName: 'pipeline_status.json',
  sheetId: '188NBAZY8oi-YnIA4gEXbbqdL1GH4oD7i4T6HU3rSa_w',
  sheetName: 'Publications',
  cacheSeconds: 20,
  maxFiles: 150,
  etaBaseSec: 90,
  etaFactor: 1.5,
  mixThreshold: 0.8,
  completedDays: 14,
  activeWindowSec: 10800,
  queueMaxSec: 86400
};

var TYPES = {
  shorts: { label: '논문 쇼츠' },
  researchtube: { label: '리서치튜브' },
  skom: { label: 'SKOM' },
  breedbeam: { label: '브리드빔' },
  other: { label: '기타' }
};

var STEPS = ['대본', '렌더', '미니PC 더빙', '믹싱', '업로드', '완료'];

function doGet(e) {
  var params = (e && e.parameter) || {};
  var body = JSON.stringify(getStatus_(params.refresh === '1'));
  if (params.callback) {
    return ContentService.createTextOutput(safeCb_(String(params.callback)) + '(' + body + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

function getStatus_(skipCache) {
  var cache = CacheService.getScriptCache();
  if (!skipCache) {
    var hit = cache.get('status_v1');
    if (hit) return JSON.parse(hit);
  }
  var result;
  try {
    result = buildStatus_();
  } catch (err) {
    result = { ok: false, error: String(err && err.message ? err.message : err),
      generated_at: nowIso_(), jobs: [], completed: [],
      summary: { active: 0, queued: 0, done_today: 0, done_total: 0 } };
  }
  try { cache.put('status_v1', JSON.stringify(result), CFG.cacheSeconds); } catch (e) {}
  return result;
}

function buildStatus_() {
  var t0 = new Date().getTime();
  var status = readPipelineStatus_();
  var papers = readPaperIndex_();
  var queue = DriveApp.getFolderById(CFG.queueFolderId);
  var inFiles = listFiles_(getFolder_(queue, 'input', CFG.inputId));
  var procFiles = listFiles_(getFolder_(queue, 'processed', CFG.processedId));
  var outFiles = listFiles_(getFolder_(queue, 'output', CFG.outputId));
  var jobs = assembleJobs_(inFiles, procFiles, outFiles);
  var now = t0;
  var cutoff = now - CFG.completedDays * 86400000;
  var active = [];
  var completed = [];
  var doneToday = 0;
  var hiddenTests = 0;

  for (var i = 0; i < jobs.length; i++) {
    var j = jobs[i];
    if (!j.done) {
      var ageSec = (now - (j.inProcessed ? j.updatedAt : j.createdAt).getTime()) / 1000;
      var limitSec = j.inProcessed ? CFG.activeWindowSec : CFG.queueMaxSec;
      if (ageSec > limitSec) continue;
    }
    var meta = overrideFor_(status, j.id) || {};
    var cls = classify_(j.id, meta.type);
    var isTest = isTest_(j.id);
    var audio = 0;
    if (!j.done && j.scriptFileId) audio = audioSecondsOf_(j.scriptFileId);
    var est = meta.eta_seconds || Math.round(CFG.etaBaseSec + CFG.etaFactor * audio);
    var stageIndex = 2;
    var state = '대기';
    if (j.done) {
      stageIndex = 5; state = '완료';
    } else if (j.inProcessed) {
      var elapsed = Math.max(0, (now - j.updatedAt.getTime()) / 1000);
      if (elapsed > est * CFG.mixThreshold) { stageIndex = 3; state = '믹싱'; }
      else { stageIndex = 2; state = '더빙 중'; }
    }
    var item = {
      id: j.id,
      type: cls,
      type_label: TYPES[cls].label,
      title: meta.title || titleOf_(j.id, cls, papers),
      stage_index: stageIndex,
      stage_label: meta.stage_label || state,
      steps: STEPS,
      started_at: iso_(j.createdAt),
      updated_at: iso_(j.updatedAt),
      queued_seconds: Math.round(Math.max(0, (now - j.createdAt.getTime()) / 1000)),
      eta_seconds: j.done ? 0 : est,
      is_test: isTest,
      links: {
        drive: j.dubbedFileId ? 'https://drive.google.com/file/d/' + j.dubbedFileId + '/view'
          : (j.videoFileId ? 'https://drive.google.com/file/d/' + j.videoFileId + '/view' : ''),
        youtube: meta.youtube || youtubeOf_(j.id, papers)
      }
    };
    if (j.done) {
      item.finished_at = iso_(j.finishedAt);
      if (j.finishedAt.getTime() > cutoff && !isTest) completed.push(item);
      if (sameDay_(j.finishedAt, new Date())) doneToday++;
      if (isTest) hiddenTests++;
    } else if (!isTest) {
      active.push(item);
    }
  }

  active.sort(function (a, b) { return new Date(a.started_at) - new Date(b.started_at); });
  var cursor = 0;
  for (var k = 0; k < active.length; k++) {
    var a = active[k];
    if (a.stage_label === '믹싱' || a.stage_label === '더빙 중') {
      var left = Math.max(0, a.eta_seconds - a.queued_seconds);
      cursor = Math.max(cursor, left);
      a.remaining_seconds = Math.round(left);
    } else {
      a.remaining_seconds = Math.round(cursor + a.eta_seconds);
      cursor += a.eta_seconds;
    }
    a.progress = Math.min(0.98, (a.stage_index + (a.stage_label === '믹싱' ? 0.5 : 0.25)) / STEPS.length);
  }

  completed.sort(function (a, b) { return new Date(b.finished_at) - new Date(a.finished_at); });
  completed = completed.slice(0, 12);
  var running = 0;
  var queued = 0;
  for (var q = 0; q < active.length; q++) {
    if (active[q].stage_label === '대기') queued++; else running++;
  }

  return {
    ok: true,
    generated_at: nowIso_(),
    source: 'drive-scan',
    summary: {
      active: active.length,
      queued: queued,
      running: running,
      done_today: doneToday,
      done_total: completed.length,
      hidden_tests: hiddenTests,
      worker: running > 0 ? 'busy' : 'idle'
    },
    jobs: active,
    completed: completed,
    server_ms: new Date().getTime() - t0
  };
}

function getFolder_(parent, name, fallbackId) {
  var it = parent.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return DriveApp.getFolderById(fallbackId);
}

function listFiles_(folder) {
  var out = [];
  var it = folder.getFiles();
  var n = 0;
  while (it.hasNext() && n < CFG.maxFiles) {
    var f = it.next();
    out.push({ id: f.getId(), name: f.getName(), created: f.getDateCreated(), updated: f.getLastUpdated() });
    n++;
  }
  return out;
}

function assembleJobs_(inFiles, procFiles, outFiles) {
  var map = {};
  var i, j, f;
  for (i = 0; i < inFiles.length; i++) {
    f = inFiles[i];
    j = slot_(map, jobIdOf_(f.name));
    j.inInput = true;
    if (ends_(f.name, '.json')) j.scriptFileId = f.id;
    if (ends_(f.name, '.mp4')) j.videoFileId = f.id;
    track_(j, f);
  }
  for (i = 0; i < procFiles.length; i++) {
    f = procFiles[i];
    j = slot_(map, jobIdOf_(f.name));
    j.inProcessed = true;
    if (ends_(f.name, '.json')) j.scriptFileId = f.id;
    if (ends_(f.name, '.mp4')) j.videoFileId = f.id;
    track_(j, f);
  }
  for (i = 0; i < outFiles.length; i++) {
    f = outFiles[i];
    j = slot_(map, jobIdOf_(f.name));
    if (ends_(f.name, '_dubbed.mp4')) { j.dubbedFileId = f.id; j.done = true; j.finishedAt = f.updated; }
    if (ends_(f.name, '_done.json')) { j.done = true; j.finishedAt = f.updated; }
    track_(j, f);
  }
  var list = [];
  for (var k in map) {
    var x = map[k];
    if (!x.createdAt) x.createdAt = x.updatedAt || new Date();
    if (!x.updatedAt) x.updatedAt = x.createdAt;
    if (x.done && !x.finishedAt) x.finishedAt = x.updatedAt;
    list.push(x);
  }
  return list;
}

function slot_(map, id) {
  if (!map[id]) map[id] = { id: id, createdAt: null, updatedAt: null };
  return map[id];
}

function track_(j, f) {
  if (!j.createdAt || f.created < j.createdAt) j.createdAt = f.created;
  if (!j.updatedAt || f.updated > j.updatedAt) j.updatedAt = f.updated;
}

function jobIdOf_(name) {
  var s = strip_(name, '_dubbed.mp4');
  s = strip_(s, '_done.json');
  s = strip_(s, '_bgm.mp3');
  var cuts = ['.mp4', '.json', '.wav', '.mp3', '.srt', '.txt'];
  for (var i = 0; i < cuts.length; i++) s = strip_(s, cuts[i]);
  return s;
}

function strip_(s, suf) {
  return ends_(s, suf) ? s.slice(0, s.length - suf.length) : s;
}

function ends_(s, suf) {
  return s.length >= suf.length && s.slice(s.length - suf.length) === suf;
}

function readPipelineStatus_() {
  try {
    var folder = DriveApp.getFolderById(CFG.queueFolderId);
    var it = folder.getFilesByName(CFG.statusFileName);
    if (!it.hasNext()) return null;
    return JSON.parse(it.next().getBlob().getDataAsString('UTF-8'));
  } catch (e) {
    return null;
  }
}

function overrideFor_(status, id) {
  if (!status || !status.jobs || !status.jobs.length) return null;
  for (var i = 0; i < status.jobs.length; i++) {
    if (String(status.jobs[i].id) === id) return status.jobs[i];
  }
  return null;
}

function classify_(id, forced) {
  if (forced && TYPES[forced]) return forced;
  var s = String(id).toLowerCase();
  if (starts_(s, 'snrp') || starts_(s, 'snr_p') || s.indexOf('shorts') >= 0) return 'shorts';
  if (s.indexOf('skom') >= 0) return 'skom';
  if (starts_(s, 'bb_') || starts_(s, 'bb-') || s.indexOf('breedbeam') >= 0 || s.indexOf('breath') >= 0) return 'breedbeam';
  if (s.indexOf('researchtube') >= 0 || s.indexOf('weekly') >= 0 || s.indexOf('_w10') >= 0 || s.indexOf('w10st') >= 0) return 'researchtube';
  return 'other';
}

function starts_(s, pre) {
  return s.slice(0, pre.length) === pre;
}

function isTest_(id) {
  var s = String(id).toLowerCase();
  var words = ['calib', 'speedtest', '_test', '_dry', 'dry_', 'outro_fix', '_sample', '_demo'];
  for (var i = 0; i < words.length; i++) if (s.indexOf(words[i]) >= 0) return true;
  return false;
}

function titleOf_(id, cls, papers) {
  var s = String(id);
  if (cls === 'shorts') {
    var num = snrpKey_(s);
    if (!num) return s;
    var p = papers[num];
    var lang = s.toLowerCase().indexOf('_ko') >= 0 ? ' (한)' : (s.toLowerCase().indexOf('_en') >= 0 ? ' (영)' : '');
    if (p && p.title) return num + ' · ' + shorten_(p.title, 72) + lang;
    return num + lang;
  }
  if (cls === 'researchtube') {
    var parts = s.split('_');
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].toLowerCase() === 'weekly10' && parts.length > i + 2) {
        return '위클리 10 · ' + parts[i + 1] + '년 ' + Number(parts[i + 2]) + '월 ' + Number(digits_(parts[i + 3] || '1') || 1) + '주차';
      }
    }
    if (s.toLowerCase().indexOf('w10st') >= 0) return '위클리 10 (1.5배속 작업)';
    return '위클리 10 · ' + s;
  }
  if (cls === 'skom') {
    var t = s;
    if (starts_(t.toLowerCase(), 'skom_')) t = t.slice(5);
    if (starts_(t.toLowerCase(), 'skom-')) t = t.slice(5);
    return t ? 'SKOM · ' + t : 'SKOM';
  }
  if (cls === 'breedbeam') {
    var lower = s.toLowerCase();
    var at = lower.indexOf('ep');
    if (at >= 0) {
      var d = digits_(s.slice(at + 2, at + 5));
      if (d) return '브리드빔 EP' + ('0' + d).slice(-2);
    }
    return '브리드빔 · ' + s;
  }
  return s;
}

function snrpKey_(id) {
  var m = String(id).toLowerCase();
  var at = m.indexOf('snrp');
  if (at < 0) return '';
  var d = digits_(m.slice(at + 4, at + 8));
  if (!d) return '';
  return 'SNRP' + ('00' + d).slice(-3);
}

function digits_(s) {
  var o = '';
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (c >= '0' && c <= '9') o += c; else break;
  }
  return o;
}

function shorten_(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function readPaperIndex_() {
  var idx = {};
  try {
    var sh = SpreadsheetApp.openById(CFG.sheetId).getSheetByName(CFG.sheetName);
    if (!sh) return idx;
    var last = Math.min(sh.getLastRow(), 600);
    if (last < 2) return idx;
    var ids = sh.getRange(2, 1, last - 1, 1).getValues();
    var titles = sh.getRange(2, 3, last - 1, 1).getValues();
    var links = sh.getRange(2, 19, last - 1, 3).getValues();
    for (var i = 0; i < ids.length; i++) {
      var key = String(ids[i][0]).trim();
      if (!key) continue;
      idx[key.toUpperCase()] = {
        title: String(titles[i][0] || ''),
        youtube_ko: String(links[i][0] || ''),
        youtube_en: String(links[i][1] || ''),
        status: String(links[i][2] || '')
      };
    }
  } catch (e) {}
  return idx;
}

function youtubeOf_(id, papers) {
  var key = snrpKey_(id);
  var p = key ? papers[key] : null;
  if (!p) return '';
  return p.youtube_ko || p.youtube_en || '';
}

function audioSecondsOf_(fileId) {
  try {
    var data = JSON.parse(DriveApp.getFileById(fileId).getBlob().getDataAsString('UTF-8'));
    var cuts = data.cuts || [];
    var max = 0;
    for (var i = 0; i < cuts.length; i++) {
      var c = cuts[i];
      var end = Number(c.end || 0);
      if (end > max) max = end;
      if (!end && c.text) max += String(c.text).length / 5.2;
    }
    return Math.round(max);
  } catch (e) {
    return 0;
  }
}

var DOLLAR = String.fromCharCode(36);

function safeCb_(s) {
  var out = '';
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    var ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
      c === '_' || c === DOLLAR || c === '.';
    if (ok) out += c;
  }
  return out || 'callback';
}

function sameDay_(a, b) {
  return dstr_(a) === dstr_(b);
}

function dstr_(d) {
  return Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd');
}

function iso_(d) {
  if (!d) return '';
  return Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd|HH:mm:ss').replace('|', 'T') + '+09:00';
}

function nowIso_() {
  return iso_(new Date());
}

function testApi() {
  Logger.log(JSON.stringify(buildStatus_(), null, 2).slice(0, 4000));
}
