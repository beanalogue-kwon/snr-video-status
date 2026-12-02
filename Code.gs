/**
 * SNR Video Status API
 * S&R Lab 영상 제작 현황 대시보드용 JSON API (Google Apps Script 웹앱)
 *
 * 데이터 원천
 *  1) Pickle_Shorts_Queue (input / processed / output) 스캔
 *  2) 선택: Pickle_Shorts_Queue/pipeline_status.json (있으면 우선 반영)
 *  3) SNR_Publications_DB 시트 (논문 쇼츠 유튜브 링크·제목)
 *
 * GET /exec                -> JSON
 * GET /exec?callback=fn    -> JSONP (fn({...}))
 * GET /exec?refresh=1      -> 캐시 무시
 */

var CFG = {
  queueFolderId: '1MgiGXeOTHFL1SyFffqka628Uy8wQAEhF',
  inputId:  '1ycQK4ih21oGqcq4csd87fOFnDCfa2lXp',
  processedId: '1bNTV1y003w05WqCZM6iRcwYOcTfXP-9e',
  outputId: '1WLJUCYyZfMx5riOpxDaUHhhjys-sfvO',
  statusFileName: 'pipeline_status.json',
  sheetId: '188NBAZY8oi-YnIA4gEXbbqdL1GH4oD7i4T6HU3rSa_w',
  sheetName: 'Publications',
  cacheSeconds: 20,
  maxFiles: 150,
  // 실측 기반 추정: 큐 투입 -> 더빙·믹싱 완료 = 90초 + 음성 길이 x 1.5
  etaBaseSec: 90,
  etaFactor: 1.5,
  // 이 시간이 지나면 믹싱 단계로 표시
  mixThreshold: 0.8,
  completedDays: 14
};

var TYPES = {
  shorts:        { label: '논문 쇼츠',   color: '#2E7D6B' },
  researchtube:  { label: '리서치튜브',  color: '#B5651D' },
  skom:          { label: 'SKOM',        color: '#7A5AA6' },
  breedbeam:     { label: '브리드빔',    color: '#C0463C' },
  other:         { label: '기타',        color: '#6B7280' }
};

var STEPS = ['대본', '렌더', '미니PC 더빙', '믹싱', '업로드', '완료'];

function doGet(e) {
  var params = (e && e.parameter) || {};
  var payload = getStatus_(params.refresh === '1');
  var body = JSON.stringify(payload);
  if (params.callback) {
    var cb = String(params.callback).replace(/[^\w$.\[\]]/g, '');
    return ContentService.createTextOutput(cb + '(' + body + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(body)
    .setMimeType(ContentService.MimeType.JSON);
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
    result = {
      ok: false,
      error: String(err && err.message ? err.message : err),
      generated_at: nowIso_(),
      jobs: [],
      completed: [],
      summary: { active: 0, queued: 0, done_today: 0, done_total: 0 }
    };
  }
  try { cache.put('status_v1', JSON.stringify(result), CFG.cacheSeconds); } catch (e) {}
  return result;
}

function buildStatus_() {
  var t0 = new Date().getTime();
  var status = readPipelineStatus_();
  var papers = readPaperIndex_();

  var queue = DriveApp.getFolderById(CFG.queueFolderId);
  var input = getFolder_(queue, 'input', CFG.inputId);
  var processed = getFolder_(queue, 'processed', CFG.processedId);
  var output = getFolder_(queue, 'output', CFG.outputId);

  var inFiles = listFiles_(input);
  var procFiles = listFiles_(processed);
  var outFiles = listFiles_(output);

  var jobs = assembleJobs_(inFiles, procFiles, outFiles);
  var now = new Date().getTime();

  // ---- 단계·제목·예상 시간 계산 -------------------------------------------
  var active = [];
  var completed = [];
  var cutoff = now - CFG.completedDays * 86400000;
  var doneToday = 0;
  var hiddenTests = 0;

  for (var i = 0; i < jobs.length; i++) {
    var j = jobs[i];
    var meta = overrideFor_(status, j.id) || {};
    var cls = classify_(j.id, meta.type);
    var isTest = isTest_(j.id);

    var audio = 0;
    if (!j.done && j.scriptFileId) {
      audio = audioSecondsOf_(j.scriptFileId);
    }
    var est = meta.eta_seconds || Math.round(CFG.etaBaseSec + CFG.etaFactor * audio);

    var stageIndex = 2, state = '대기', startedAt = j.createdAt, updatedAt = j.updatedAt;
    if (j.done) {
      stageIndex = 5; state = '완료';
    } else if (j.inProcessed) {
      var elapsed = Math.max(0, (now - j.updatedAt) / 1000);
      if (elapsed > est * CFG.mixThreshold) { stageIndex = 3; state = '믹싱'; }
      else { stageIndex = 2; state = '더빙 중'; }
    } else {
      stageIndex = 2; state = '대기';
    }

    var item = {
      id: j.id,
      type: cls,
      type_label: TYPES[cls].label,
      title: meta.title || titleOf_(j.id, cls, papers),
      stage_index: stageIndex,
      stage_label: meta.stage_label || state,
      steps: STEPS,
      started_at: iso_(startedAt),
      updated_at: iso_(updatedAt),
      queued_seconds: Math.round(Math.max(0, (now - startedAt) / 1000)),
      eta_seconds: j.done ? 0 : est,
      is_test: isTest,
      links: {
        drive: j.dubbedFileId ? 'https://drive.google.com/file/d/' + j.dubbedFileId + '/view'
             : (j.videoFileId ? 'https://drive.google.com/file/d/' + j.videoFileId + '/view' : ''),
        youtube: meta.youtube || youtubeOf_(j.id, papers)
      }
    };

    if (j.done) {
      item.finished_at = iso_(j.finishedAt || j.updatedAt);
      item.links.drive = item.links.drive || '';
      if (j.finishedAt && j.finishedAt.getTime() > cutoff) {
        if (!isTest) completed.push(item);
      }
      if (j.finishedAt && sameDay_(j.finishedAt, new Date())) doneToday++;
      if (isTest) { hiddenTests++; }
    } else {
      if (!isTest) active.push(item);
    }
  }

  // 대기 순서대로 예상 남은 시간 누적 계산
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

  completed.sort(function (a, b) {
    return new Date(b.finished_at) - new Date(a.finished_at);
  });
  completed = completed.slice(0, 12);

  return {
    ok: true,
    generated_at: nowIso_(),
    source: 'drive-scan',
    summary: {
      active: active.length,
      queued: active.filter(function (x) { return x.stage_label === '대기'; }).length,
      running: active.filter(function (x) { return x.stage_label !== '대기'; }).length,
      done_today: doneToday,
      done_total: completed.length,
      hidden_tests: hiddenTests,
      worker: active.filter(function (x) { return x.stage_label !== '대기'; }).length ? 'busy' : 'idle'
    },
    jobs: active,
    completed: completed,
    server_ms: new Date().getTime() - t0
  };
}

// ---- 큐 스캔 --------------------------------------------------------------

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
    out.push({
      id: f.getId(),
      name: f.getName(),
      size: f.getSize(),
      created: f.getDateCreated(),
      updated: f.getLastUpdated()
    });
    n++;
  }
  return out;
}

function assembleJobs_(inFiles, procFiles, outFiles) {
  var map = {};
  function slot(id) {
    if (!map[id]) map[id] = { id: id, createdAt: null, updatedAt: null };
    return map[id];
  }
  function jobIdOf(name) {
    return name.replace(/_dubbed\.mp4$/i, '')
      .replace(/_done\.json$/i, '')
      .replace(/_bgm\.mp3$/i, '')
      .replace(/\.(mp4|json|wav|mp3|srt|txt)$/i, '');
  }
  var i, j, f;
  for (i = 0; i < inFiles.length; i++) {
    f = inFiles[i]; j = slot(jobIdOf(f.name));
    j.inInput = true;
    if (/\.json$/i.test(f.name)) j.scriptFileId = f.id;
    if (/\.mp4$/i.test(f.name)) j.videoFileId = f.id;
    if (!j.createdAt || f.created < j.createdAt) j.createdAt = f.created;
    if (!j.updatedAt || f.updatedAt > j.updatedAt) j.updatedAt = f.updatedAt;
  }
  for (i = 0; i < procFiles.length; i++) {
    f = procFiles[i]; j = slot(jobIdOf(f.name));
    j.inProcessed = true;
    if (/\.json$/i.test(f.name)) j.scriptFileId = f.id;
    if (/\.mp4$/i.test(f.name)) j.videoFileId = f.id;
    if (!j.createdAt || f.created < j.createdAt) j.createdAt = f.created;
    if (!j.updatedAt || f.updatedAt > j.updatedAt) j.updatedAt = f.updatedAt;
  }
  for (i = 0; i < outFiles.length; i++) {
    f = outFiles[i]; j = slot(jobIdOf(f.name));
    if (/_dubbed\.mp4$/i.test(f.name)) { j.dubbedFileId = f.id; j.done = true; j.finishedAt = f.updated; }
    if (/_done\.json$/i.test(f.name)) { j.done = true; j.finishedAt = f.updated; j.doneFileId = f.id; }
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

function readPipelineStatus_() {
  try {
    var folder = DriveApp.getFolderById(CFG.queueFolderId);
    var it = folder.getFilesByName(CFG.statusFileName);
    if (!it.hasNext()) return null;
    var txt = it.next().getBlob().getDataAsString('UTF-8');
    return JSON.parse(txt);
  } catch (e) {
    return null;
  }
}

function overrideFor_(status, id) {
  if (!status || !status.jobs) return null;
  var arr = status.jobs;
  if (Object.prototype.toString.call(arr) !== '[object Array]') return null;
  for (var i = 0; i < arr.length; i++) {
    if (String(arr[i].id) === id) return arr[i];
  }
  return null;
}

// ---- 분류·제목·링크 -------------------------------------------------------

function classify_(id, forced) {
  if (forced && TYPES[forced]) return forced;
  var s = String(id).toLowerCase();
  if (/^snrp\d/.test(s) || /^snr_p/.test(s) || /shorts/.test(s)) return 'shorts';
  if (/skom/.test(s)) return 'skom';
  if (/^bb[_-]|breedbeam|breath/.test(s)) return 'breedbeam';
  if (/researchtube|weekly|_w10|w10st/.test(s)) return 'researchtube';
  return 'other';
}

function isTest_(id) {
  return /calib|speedtest|_test|_dry|dry_|outro_fix|_sample|_demo/i.test(id);
}

function titleOf_(id, cls, papers) {
  if (cls === 'shorts') {
    var m = String(id).match(/snrp(\d+)/i);
    if (m) {
      var key = 'SNRP' + ('00' + m[1]).slice(-3);
      if (papers[key] && papers[key].title) {
        return key + ' · ' + shorten_(papers[key].title, 72);
      }
      return key;
    }
    return id;
  }
  if (cls === 'researchtube') {
    var t = String(id);
    var w = t.match(/Weekly10_(\d{4})_(\d{1,2})_W(\d+)/i);
    if (w) return '위클리 10 · ' + w[1] + '년 ' + Number(w[2]) + '월 ' + Number(w[3]) + '주차';
    if (/w10st/i.test(t)) return '위클리 10 (1.5배속 작업)';
    return '위클리 10 · ' + t;
  }
  if (cls === 'skom') {
    var s = String(id).replace(/^skom[_-]?/i, '').replace(/_/g, ' ').trim();
    return s ? 'SKOM · ' + s : 'SKOM';
  }
  if (cls === 'breedbeam') {
    var b = String(id).match(/ep(\d+)/i);
    return b ? '브리드빔 EP' + ('0' + b[1]).slice(-2) : '브리드빔 · ' + String(id).replace(/_/g, ' ');
  }
  return String(id).replace(/_/g, ' ');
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
  var m = String(id).match(/snrp(\d+)/i);
  if (!m) return '';
  var key = 'SNRP' + ('00' + m[1]).slice(-3);
  var p = papers[key];
  if (!p) return '';
  return p.youtube_ko || p.youtube_en || '';
}

// ---- 유틸 -----------------------------------------------------------------

function audioSecondsOf_(fileId) {
  try {
    var txt = DriveApp.getFileById(fileId).getBlob().getDataAsString('UTF-8');
    var data = JSON.parse(txt);
    var cuts = data.cuts || [];
    var max = 0;
    for (var i = 0; i < cuts.length; i++) {
      var c = cuts[i];
      var end = Number(c.end || 0);
      if (end > max) max = end;
      if (!end && c.text) max += String(c.text).length / 5.2; // 초당 약 5.2자(한국어)
    }
    return Math.round(max);
  } catch (e) {
    return 0;
  }
}

function sameDay_(a, b) {
  return Utilities.formatDate(a, 'Asia/Seoul', 'yyyy-MM-dd') ===
         Utilities.formatDate(b, 'Asia/Seoul', 'yyyy-MM-dd');
}

function iso_(d) {
  if (!d) return '';
  return Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd|HH:mm:ss').replace('|', 'T') + '+09:00';
}

function nowIso_() {
  return iso_(new Date());
}

// 수동 확인용 (에디터에서 실행)
function testApi() {
  var r = buildStatus_();
  Logger.log(JSON.stringify(r, null, 2).slice(0, 4000));
}
