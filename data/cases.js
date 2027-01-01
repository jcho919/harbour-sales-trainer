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
    if (sourceType !== 'voice' && sourceType !== 'audio_file') sourceType = 'text';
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

  global.SalesTrainer = global.SalesTrainer || {};
  global.SalesTrainer.CaseLibrary = {
    normalizeCase: normalizeCase,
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
