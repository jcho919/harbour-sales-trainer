(function (global) {
  'use strict';

  var STORAGE_KEY = 'hf_trainer_shared_cases';
  var cachedCases = [];
  var serverSynced = false;

  function getNS() {
    return global.SalesTrainer || {};
  }

  function getServerBase() {
    var VE = getNS().VoiceEngine;
    if (VE && typeof VE.getLocalApiBase === 'function') {
      var b = VE.getLocalApiBase();
      if (b) return b;
    }
    var loc = global.location;
    if (loc && (loc.protocol === 'http:' || loc.protocol === 'https:')) {
      return '';
    }
    return '';
  }

  function canCallServer() {
    if (typeof fetch !== 'function') return false;
    var loc = global.location;
    if (loc) {
      var h = String(loc.hostname || '').toLowerCase();
      if (h === 'localhost' || h === '127.0.0.1') return true;
    }
    var VE = getNS().VoiceEngine;
    return Boolean(VE && typeof VE.getLocalApiBase === 'function' && VE.getLocalApiBase());
  }

  function normalizeTags(raw) {
    if (Array.isArray(raw)) {
      return raw.map(function (t) { return String(t || '').trim(); }).filter(Boolean).slice(0, 12);
    }
    if (typeof raw === 'string') {
      return raw.split(/[,，、;\s]+/).map(function (t) { return t.trim(); }).filter(Boolean).slice(0, 12);
    }
    return [];
  }

  function normalizeCase(raw) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var nowIso = new Date().toISOString();
    var sourceType = String(src.sourceType || 'text');
    if (sourceType !== 'voice' && sourceType !== 'audio_file' && sourceType !== 'doc_file') sourceType = 'text';
    var id = String(src.id || '').trim() || ('case_' + Date.now() + '_' + Math.floor(Math.random() * 10000));
    var title = String(src.title || '').trim();
    var content = String(src.content || '').trim();
    if (!title && content) {
      title = content.replace(/\s+/g, ' ').slice(0, 26);
    }
    return {
      id: id,
      title: title || '未命名實戰案例',
      author: String(src.author || '').trim(),
      moduleId: String(src.moduleId || 'all').trim() || 'all',
      clientType: String(src.clientType || '').trim(),
      sourceType: sourceType,
      content: content,
      keyQuote: String(src.keyQuote || '').trim(),
      tags: normalizeTags(src.tags),
      enabled: src.enabled === undefined ? true : Boolean(src.enabled),
      createdAt: String(src.createdAt || nowIso),
      updatedAt: String(src.updatedAt || nowIso)
    };
  }

  function readLocal() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return [];
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.map(normalizeCase).filter(function (c) { return Boolean(c.content || c.keyQuote); });
    } catch (e) {
      return [];
    }
  }

  function writeLocal(list) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 100)));
      }
    } catch (e) { /* ignore */ }
  }

  // Hydrate synchronously from localStorage so UI & engines have immediate access
  cachedCases = readLocal();

  function getCachedCases() {
    return cachedCases.map(function (c) { return JSON.parse(JSON.stringify(c)); });
  }

  function isServerSynced() {
    return serverSynced;
  }

  function upsertLocal(item) {
    var found = -1;
    for (var i = 0; i < cachedCases.length; i++) {
      if (cachedCases[i].id === item.id) {
        found = i;
        break;
      }
    }
    if (found !== -1) {
      cachedCases[found] = item;
    } else {
      cachedCases.unshift(item);
    }
    writeLocal(cachedCases);
    return item;
  }

  function syncFromServer() {
    if (!canCallServer()) {
      serverSynced = false;
      var loc = global.location;
      if (typeof fetch === 'function' && loc && (loc.protocol === 'http:' || loc.protocol === 'https:')) {
        // Static hosting (e.g. GitHub Pages): read-only load of committed data/shared_cases.json
        return fetch('data/shared_cases.json', { cache: 'no-store' })
          .then(function (res) {
            if (!res.ok) throw new Error('no static cases file');
            return res.json();
          })
          .then(function (data) {
            if (Array.isArray(data)) {
              for (var i = 0; i < data.length; i++) {
                var norm = normalizeCase(data[i]);
                if (!norm.content && !norm.keyQuote) continue;
                var exists = false;
                for (var j = 0; j < cachedCases.length; j++) {
                  if (cachedCases[j].id === norm.id) { exists = true; break; }
                }
                if (!exists) cachedCases.push(norm);
              }
              writeLocal(cachedCases);
            }
            return getCachedCases();
          })
          .catch(function () {
            return getCachedCases();
          });
      }
      return Promise.resolve(getCachedCases());
    }
    var url = getServerBase() + '/api/cases';
    return fetch(url, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.ok || !Array.isArray(data.cases)) {
          throw new Error('invalid cases response');
        }
        serverSynced = true;
        cachedCases = data.cases.map(normalizeCase);
        writeLocal(cachedCases);
        return getCachedCases();
      })
      .catch(function () {
        serverSynced = false;
        return getCachedCases();
      });
  }

  function saveCase(caseData) {
    var item = normalizeCase(caseData);
    item.updatedAt = new Date().toISOString();
    if (!caseData || !caseData.createdAt) {
      // Preserve existing createdAt when updating an existing item
      for (var i = 0; i < cachedCases.length; i++) {
        if (cachedCases[i].id === item.id) {
          item.createdAt = cachedCases[i].createdAt;
          break;
        }
      }
    }
    upsertLocal(item);

    if (!canCallServer()) {
      return Promise.resolve({ ok: true, item: JSON.parse(JSON.stringify(item)), synced: false });
    }
    return fetch(getServerBase() + '/api/cases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(item)
    })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (data && data.ok && Array.isArray(data.cases)) {
          serverSynced = true;
          cachedCases = data.cases.map(normalizeCase);
          writeLocal(cachedCases);
        }
        return { ok: true, item: JSON.parse(JSON.stringify(item)), synced: true };
      })
      .catch(function () {
        serverSynced = false;
        return { ok: true, item: JSON.parse(JSON.stringify(item)), synced: false };
      });
  }

  function deleteCase(id) {
    var targetId = String(id || '').trim();
    cachedCases = cachedCases.filter(function (c) { return c.id !== targetId; });
    writeLocal(cachedCases);

    if (!canCallServer()) {
      return Promise.resolve({ ok: true, synced: false });
    }
    return fetch(getServerBase() + '/api/cases?id=' + encodeURIComponent(targetId), {
      method: 'DELETE'
    })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (data && data.ok && Array.isArray(data.cases)) {
          serverSynced = true;
          cachedCases = data.cases.map(normalizeCase);
          writeLocal(cachedCases);
        }
        return { ok: true, synced: true };
      })
      .catch(function () {
        serverSynced = false;
        return { ok: true, synced: false };
      });
  }

  function toggleCaseEnabled(id) {
    var target = null;
    for (var i = 0; i < cachedCases.length; i++) {
      if (cachedCases[i].id === id) {
        target = JSON.parse(JSON.stringify(cachedCases[i]));
        break;
      }
    }
    if (!target) return Promise.resolve({ ok: false });
    target.enabled = !target.enabled;
    return saveCase(target);
  }

  function importCases(arr) {
    var list = Array.isArray(arr) ? arr : [];
    var normalized = list.map(normalizeCase).filter(function (c) { return Boolean(c.content || c.keyQuote); });
    for (var i = 0; i < normalized.length; i++) {
      upsertLocal(normalized[i]);
    }
    if (!canCallServer()) {
      return Promise.resolve({ ok: true, count: normalized.length, synced: false });
    }
    return fetch(getServerBase() + '/api/cases/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cases: normalized })
    })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (data && data.ok && Array.isArray(data.cases)) {
          serverSynced = true;
          cachedCases = data.cases.map(normalizeCase);
          writeLocal(cachedCases);
        }
        return { ok: true, count: normalized.length, synced: true };
      })
      .catch(function () {
        serverSynced = false;
        return { ok: true, count: normalized.length, synced: false };
      });
  }

  function exportCasesJson() {
    return JSON.stringify(cachedCases, null, 2);
  }

  function extractKeywords(text) {
    var s = String(text || '').toLowerCase();
    var tokens = s.match(/[\u4e00-\u9fa5]{2,4}|[a-z0-9]{2,}/g) || [];
    var seen = {};
    var out = [];
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (!seen[tk]) {
        seen[tk] = true;
        out.push(tk);
      }
    }
    return out;
  }

  function getRelevantCases(sessionOrConfig, limit) {
    var maxItems = Number(limit) > 0 ? Number(limit) : 5;
    var primaryId = '';
    var secondaryId = '';
    var contextText = '';

    if (sessionOrConfig) {
      if (sessionOrConfig.primaryModule && typeof sessionOrConfig.primaryModule === 'object') {
        primaryId = String(sessionOrConfig.primaryModule.id || '');
      } else if (sessionOrConfig.config && sessionOrConfig.config.primaryModule) {
        primaryId = String(sessionOrConfig.config.primaryModule || '');
      } else if (typeof sessionOrConfig.primaryModule === 'string') {
        primaryId = sessionOrConfig.primaryModule;
      }

      if (sessionOrConfig.secondaryModule && typeof sessionOrConfig.secondaryModule === 'object') {
        secondaryId = String(sessionOrConfig.secondaryModule.id || '');
      } else if (sessionOrConfig.config && sessionOrConfig.config.secondaryModule) {
        secondaryId = String(sessionOrConfig.config.secondaryModule || '');
      } else if (typeof sessionOrConfig.secondaryModule === 'string') {
        secondaryId = sessionOrConfig.secondaryModule;
      }

      var bg = sessionOrConfig.background || {};
      var att = sessionOrConfig.attitude || {};
      var cfg = sessionOrConfig.config || {};
      contextText = [
        bg.label || '',
        bg.painPoint || '',
        bg.health || '',
        bg.existingCover || '',
        bg.residencyFunds || '',
        cfg.backgroundNote || '',
        att.label || ''
      ].join(' ');
    }

    var I18n = getNS().I18n;
    var normCtx = I18n && I18n.normalizeForMatch ? I18n.normalizeForMatch(contextText) : contextText.toLowerCase();
    var ctxKeywords = extractKeywords(normCtx);

    var scored = [];
    for (var i = 0; i < cachedCases.length; i++) {
      var c = cachedCases[i];
      if (c.enabled === false) continue;
      var score = 0;
      if (primaryId && c.moduleId === primaryId) score += 10;
      else if (secondaryId && c.moduleId === secondaryId) score += 7;
      else if (c.moduleId === 'all') score += 4;

      var hayRaw = [c.title, c.clientType, (c.tags || []).join(' '), c.content, c.keyQuote].join(' ');
      var hay = I18n && I18n.normalizeForMatch ? I18n.normalizeForMatch(hayRaw) : hayRaw.toLowerCase();
      var overlap = 0;
      for (var k = 0; k < ctxKeywords.length; k++) {
        if (ctxKeywords[k].length >= 2 && hay.indexOf(ctxKeywords[k]) !== -1) {
          overlap++;
          if (overlap >= 3) break;
        }
      }
      score += overlap * 3;
      if (score > 0) {
        scored.push({ item: c, score: score, updatedAt: c.updatedAt || '' });
      }
    }

    scored.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

    return scored.slice(0, maxItems).map(function (s) {
      return JSON.parse(JSON.stringify(s.item));
    });
  }

  function formatCasesForPrompt(session, limit) {
    var relevant = getRelevantCases(session, limit || 5);
    if (!relevant || relevant.length === 0) return '';
    var Knowledge = getNS().Knowledge;
    var lines = ['【團隊共享實戰案例庫（對話到適當時機可自然引用參考）】'];
    for (var i = 0; i < relevant.length; i++) {
      var c = relevant[i];
      var modName = '通用案例';
      if (c.moduleId && c.moduleId !== 'all' && Knowledge && Knowledge.getModule) {
        var mod = Knowledge.getModule(c.moduleId);
        if (mod && mod.shortName) modName = mod.shortName;
      }
      var meta = ['模組：' + modName];
      if (c.clientType) meta.push('適用客戶：' + c.clientType);
      if (c.author) meta.push('分享人：' + c.author);
      lines.push((i + 1) + '. 《' + c.title + '》（' + meta.join('｜') + '）');
      if (c.keyQuote) lines.push('   核心金句：' + c.keyQuote.slice(0, 160));
      if (c.content) lines.push('   案例要點：' + c.content.replace(/\s+/g, ' ').slice(0, 320));
    }
    return lines.join('\n');
  }

  function decodeXmlEntities(str) {
    return String(str || '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) { return String.fromCharCode(parseInt(hex, 16)); })
      .replace(/&#(\d+);/g, function (_, num) { return String.fromCharCode(parseInt(num, 10)); })
      .replace(/&amp;/g, '&');
  }

  function extractPptxXmlText(xmlStr) {
    var src = String(xmlStr || '');
    var pMatches = src.match(/<(?:[a-zA-Z0-9_]+:)?p\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?p>/g) || [];
    var lines = [];
    for (var i = 0; i < pMatches.length; i++) {
      var tMatches = pMatches[i].match(/<(?:[a-zA-Z0-9_]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?t>/g) || [];
      if (tMatches.length === 0) continue;
      var line = '';
      for (var j = 0; j < tMatches.length; j++) {
        var inner = tMatches[j].replace(/^<[^>]+>/, '').replace(/<\/[^>]+>$/, '');
        line += decodeXmlEntities(inner);
      }
      line = line.replace(/\s+/g, ' ').trim();
      if (line) lines.push(line);
    }
    return lines.join('\n');
  }

  function inflateRawBytes(compBytes) {
    if (typeof global.DecompressionStream !== 'function' || typeof global.Response !== 'function' || typeof global.Blob !== 'function') {
      return Promise.reject(new Error('此瀏覽器不支援前端解壓縮 PPTX，請改用本機伺服器或最新 Chrome / Safari'));
    }
    var stream = new global.Blob([compBytes]).stream().pipeThrough(new global.DecompressionStream('deflate-raw'));
    return new global.Response(stream).text();
  }

  function extractPptxClientSide(file) {
    return file.arrayBuffer().then(function (buf) {
      var view = new DataView(buf);
      var bytes = new Uint8Array(buf);
      var len = bytes.length;
      // Locate End of Central Directory (0x06054b50)
      var minPos = Math.max(0, len - 65557);
      var eocdPos = -1;
      for (var i = len - 22; i >= minPos; i--) {
        if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
          eocdPos = i;
          break;
        }
      }
      if (eocdPos === -1) {
        throw new Error('PPTX 檔案結構無效或已損毀');
      }
      var cdCount = view.getUint16(eocdPos + 10, true);
      var cdOffset = view.getUint32(eocdPos + 16, true);
      var decoder = new TextDecoder('utf-8');
      var slides = [];
      var notes = {};
      var pos = cdOffset;
      for (var e = 0; e < cdCount && pos + 46 <= len; e++) {
        if (view.getUint32(pos, true) !== 0x02014b50) break;
        var method = view.getUint16(pos + 10, true);
        var compSize = view.getUint32(pos + 20, true);
        var nameLen = view.getUint16(pos + 28, true);
        var extraLen = view.getUint16(pos + 30, true);
        var commentLen = view.getUint16(pos + 32, true);
        var localOff = view.getUint32(pos + 42, true);
        var name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
        pos += 46 + nameLen + extraLen + commentLen;
        var sm = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
        var nm = name.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/);
        if (sm) slides.push({ num: Number(sm[1]), method: method, compSize: compSize, localOff: localOff });
        else if (nm) notes[Number(nm[1])] = { method: method, compSize: compSize, localOff: localOff };
      }
      slides.sort(function (a, b) { return a.num - b.num; });

      function readEntry(ent) {
        var lNameLen = view.getUint16(ent.localOff + 26, true);
        var lExtraLen = view.getUint16(ent.localOff + 28, true);
        var start = ent.localOff + 30 + lNameLen + lExtraLen;
        var slice = bytes.subarray(start, start + ent.compSize);
        if (ent.method === 0) return Promise.resolve(decoder.decode(slice));
        if (ent.method === 8) return inflateRawBytes(slice);
        return Promise.resolve('');
      }

      var parts = [];
      var totalLen = 0;
      var truncated = false;
      var chain = Promise.resolve();
      slides.forEach(function (sl) {
        chain = chain.then(function () {
          if (truncated) return;
          return readEntry(sl).then(function (xmlStr) {
            var sTxt = extractPptxXmlText(xmlStr);
            var nEnt = notes[sl.num];
            var nPromise = nEnt ? readEntry(nEnt).then(extractPptxXmlText).catch(function () { return ''; }) : Promise.resolve('');
            return nPromise.then(function (nTxt) {
              if (nTxt && /^\d+$/.test(nTxt.trim())) nTxt = '';
              var body = [];
              if (sTxt) body.push(sTxt);
              if (nTxt) body.push('【備註】' + nTxt);
              if (body.length === 0) return;
              var block = '[第 ' + sl.num + ' 張投影片]\n' + body.join('\n');
              if (totalLen + block.length > 12000) {
                var remain = 12000 - totalLen;
                if (remain > 60) parts.push(block.slice(0, remain));
                truncated = true;
                return;
              }
              parts.push(block);
              totalLen += block.length + 2;
            });
          });
        });
      });

      return chain.then(function () {
        return {
          ok: true,
          kind: 'pptx',
          pages: slides.length,
          extractedPages: slides.length,
          text: parts.join('\n\n').trim(),
          truncated: truncated,
          scanned: false,
          engine: 'browser-pptx'
        };
      });
    });
  }

  function loadPdfJs() {
    if (global.pdfjsLib) return Promise.resolve(global.pdfjsLib);
    if (typeof document === 'undefined') return Promise.reject(new Error('不支援於此環境載入 pdf.js'));
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      s.onload = function () {
        if (!global.pdfjsLib) {
          reject(new Error('pdf.js 載入失敗'));
          return;
        }
        global.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        resolve(global.pdfjsLib);
      };
      s.onerror = function () { reject(new Error('無法載入 PDF 解析套件，請檢查網路或啟動本地伺服器')); };
      document.head.appendChild(s);
    });
  }

  function extractPdfWithPdfJs(file) {
    return loadPdfJs().then(function (pdfjs) {
      return file.arrayBuffer().then(function (buf) {
        return pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
      });
    }).then(function (pdfDoc) {
      var total = pdfDoc.numPages || 0;
      var limit = Math.min(total, 60);
      var parts = [];
      var totalLen = 0;
      var truncated = total > 60;
      var chain = Promise.resolve();
      for (var p = 1; p <= limit; p++) {
        (function (pageNum) {
          chain = chain.then(function () {
            if (truncated) return;
            return pdfDoc.getPage(pageNum).then(function (page) {
              return page.getTextContent();
            }).then(function (tc) {
              var line = (tc.items || []).map(function (it) { return it.str || ''; }).join(' ').replace(/\s+/g, ' ').trim();
              if (!line) return;
              var block = total > 1 ? ('[第 ' + pageNum + ' 頁]\n' + line) : line;
              if (totalLen + block.length > 12000) {
                var remain = 12000 - totalLen;
                if (remain > 60) parts.push(block.slice(0, remain));
                truncated = true;
                return;
              }
              parts.push(block);
              totalLen += block.length + 2;
            });
          });
        })(p);
      }
      return chain.then(function () {
        var joined = parts.join('\n\n').trim();
        return {
          ok: true,
          kind: 'pdf',
          pages: total,
          extractedPages: parts.length,
          text: joined,
          truncated: truncated,
          scanned: !joined,
          engine: 'browser-pdfjs'
        };
      });
    });
  }

  function extractPdfClientSide(file, lang) {
    var AE = getNS().AIEngine;
    var settings = AE && AE.getSettings ? AE.getSettings() : null;
    var hasGemini = Boolean(AE && AE.isAIActive && AE.isAIActive() && settings && settings.provider === 'gemini' && AE.extractTextFromPdf);
    // Always run pdf.js FIRST (no API key needed, avoids unnecessary Gemini 400 errors)
    return extractPdfWithPdfJs(file).then(function (res) {
      if (res.scanned && hasGemini) {
        return AE.extractTextFromPdf(file, lang).then(function (txt) {
          return Object.assign({}, res, { text: txt, scanned: !txt, engine: 'gemini-pdf' });
        }).catch(function () {
          // Return scanned result cleanly so UI guides user without showing raw Gemini error
          return res;
        });
      }
      return res;
    }).catch(function (pdfErr) {
      if (hasGemini) {
        return AE.extractTextFromPdf(file, lang).then(function (txt) {
          return { ok: true, kind: 'pdf', pages: 0, extractedPages: 0, text: txt, truncated: false, scanned: !txt, engine: 'gemini-pdf' };
        });
      }
      throw pdfErr;
    });
  }

  function extractDocumentFile(file, lang) {
    if (!file) return Promise.reject(new Error('未選擇檔案'));
    var name = String(file.name || '').toLowerCase();
    var mime = String(file.type || '').toLowerCase();
    if (/\.ppt$/.test(name)) {
      return Promise.reject(new Error('不支援舊版 .ppt 格式，請先於 PowerPoint / Keynote 另存為 .pptx 或 .pdf'));
    }
    var ext = '';
    if (/\.pptx$/.test(name) || /presentationml|powerpoint/.test(mime)) ext = 'pptx';
    else if (/\.pdf$/.test(name) || /pdf/.test(mime)) ext = 'pdf';
    if (!ext) {
      return Promise.reject(new Error('僅支援 PDF (.pdf) 或 PowerPoint (.pptx) 檔案'));
    }
    if (file.size > 50 * 1024 * 1024) {
      return Promise.reject(new Error('檔案超過 50MB 上限'));
    }

    var AE = getNS().AIEngine;
    var hasGemini = Boolean(AE && AE.isAIActive && AE.isAIActive() && AE.getSettings && AE.getSettings().provider === 'gemini' && AE.extractTextFromPdf);

    if (canCallServer()) {
      return fetch(getServerBase() + '/api/extract-doc?ext=' + encodeURIComponent(ext), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file
      }).then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok || !data || !data.ok) {
            throw new Error((data && data.error) || ('HTTP ' + res.status));
          }
          if (data.kind === 'pdf' && data.scanned && hasGemini) {
            return AE.extractTextFromPdf(file, lang).then(function (txt) {
              return Object.assign({}, data, { text: txt, scanned: !txt, engine: 'gemini-pdf' });
            });
          }
          return data;
        });
      }).catch(function () {
        if (ext === 'pptx') return extractPptxClientSide(file);
        return extractPdfClientSide(file, lang);
      });
    }

    return ext === 'pptx' ? extractPptxClientSide(file) : extractPdfClientSide(file, lang);
  }

  global.SalesTrainer = global.SalesTrainer || {};
  global.SalesTrainer.CaseLibrary = {
    normalizeCase: normalizeCase,
    extractPptxXmlText: extractPptxXmlText,
    extractDocumentFile: extractDocumentFile,
    getCachedCases: getCachedCases,
    isServerSynced: isServerSynced,
    syncFromServer: syncFromServer,
    saveCase: saveCase,
    deleteCase: deleteCase,
    toggleCaseEnabled: toggleCaseEnabled,
    importCases: importCases,
    exportCasesJson: exportCasesJson,
    getRelevantCases: getRelevantCases,
    formatCasesForPrompt: formatCasesForPrompt
  };
})(typeof window !== 'undefined' ? window : globalThis);
