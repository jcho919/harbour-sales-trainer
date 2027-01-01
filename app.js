(function () {
  'use strict';

  var NS = window.SalesTrainer;
  var I18n = NS.I18n;
  var Presets = NS.Presets;
  var Knowledge = NS.Knowledge;
  var OfflineEngine = NS.OfflineEngine;
  var AIEngine = NS.AIEngine;
  var VoiceEngine = NS.VoiceEngine;
  var LiveEngine = NS.LiveEngine;
  var Avatars = NS.Avatars;
  var AvatarEngine = NS.AvatarEngine;
  var CaseLibrary = NS.CaseLibrary;
  var AuthGate = NS.AuthGate;

  var HISTORY_KEY = 'hf_trainer_history';
  var APP_VERSION = '37';

  var initConfig = JSON.parse(JSON.stringify(Presets.QUICK_PRESETS[0].config));
  if (Avatars && !initConfig.avatarId) {
    initConfig.avatarId = Avatars.getDefaultAvatarForBackground(initConfig.background);
  }

  var state = {
    view: 'setup', // 'setup' | 'chat' | 'report' | 'history'
    selectedPresetId: Presets.QUICK_PRESETS[0].id,
    config: initConfig,
    session: null,
    currentReport: null,
    hintRevealedForTurn: -1,
    isBusy: false,
    voiceSession: null,
    voiceStatus: 'idle', // 'idle' | 'starting' | 'recording' | 'transcribing' | 'error'
    voiceMode: '',
    voiceSeconds: 0,
    voiceInterim: '',
    voiceError: null,
    speakingMsgIndex: -1,
    loadingSpeechMsgIndex: -1,
    isRecording: false,
    liveSession: null,
    liveStatus: 'idle', // 'idle' | 'connecting' | 'listening' | 'speaking' | 'disconnected'
    liveDisconnected: false,
    liveMuted: false,
    liveSeconds: 0,
    liveTimerId: null,
    liveModel: '',
    liveUserStreamIdx: -1,
    liveClientStreamIdx: -1,
    handsFreeTimer: null,
    handsFreeSuppressed: false,
    avatarCtrl: null,
    avatarDrawerOpen: false,
    setupStep: 1,
    editingCustomBgId: '',
    caseInputMode: 'text',
    editingCaseId: '',
    caseFilterModule: 'all',
    caseSearchQuery: '',
    caseRecording: false,
    caseVoiceSession: null,
    caseVoiceSeconds: 0,
    caseTranscribing: false,
    caseDocExtracting: false,
    caseDocStatus: '',
    caseStructuring: false,
    caseDraft: {
      title: '',
      author: '',
      moduleId: 'all',
      clientType: '',
      sourceType: 'text',
      keyQuote: '',
      content: '',
      tags: ''
    }
  };

  function $(id) {
    return document.getElementById(id);
  }

  function T(str) {
    return I18n.t(str);
  }

  function escapeHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg) {
    var el = $('app-toast');
    if (!el) return;
    el.textContent = T(msg);
    el.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () {
      el.classList.add('hidden');
    }, 2600);
  }

  // ==================== History Storage ====================
  function loadHistory() {
    try {
      var raw = localStorage.getItem(HISTORY_KEY);
      if (!raw) return [];
      var list = JSON.parse(raw);
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  function saveReportToHistory(report) {
    var list = loadHistory();
    // Avoid duplicating exact same sessionId
    list = list.filter(function (item) { return item.sessionId !== report.sessionId; });
    list.unshift(report);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 50)));
    } catch (e) { /* ignore */ }
  }

  function deleteHistoryItem(sessionId) {
    var list = loadHistory().filter(function (item) { return item.sessionId !== sessionId; });
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    } catch (e) { /* ignore */ }
    renderHistoryView();
  }

  // ==================== Static i18n Refresh ====================
  function refreshStaticText() {
    var lang = I18n.getLang();
    document.documentElement.lang = lang === 'zh-CN' ? 'zh-CN' : 'zh-Hant';
    document.title = T('港灣金融・業務員模擬對話與評分練習系統');

    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      var key = nodes[i].getAttribute('data-i18n');
      nodes[i].textContent = T(key);
    }

    $('lang-tw').classList.toggle('active', lang === 'zh-TW');
    $('lang-cn').classList.toggle('active', lang === 'zh-CN');
    var aTw = $('auth-lang-tw');
    var aCn = $('auth-lang-cn');
    if (aTw) aTw.classList.toggle('active', lang === 'zh-TW');
    if (aCn) aCn.classList.toggle('active', lang === 'zh-CN');
    var authPwd = $('auth-password');
    if (authPwd) authPwd.placeholder = T('請輸入團隊登入密碼');

    var nameInput = $('cfg-client-name');
    if (nameInput) nameInput.placeholder = T('例如：陳總、林小姐');
    var noteInput = $('cfg-background-note');
    if (noteInput) noteInput.placeholder = T('補充客戶背景細節，例如：剛看到關店新聞、有甲狀腺結節、想比較銀行定存');
    var chatInput = $('chat-input');
    if (chatInput) {
      var isClientMode = state.session && state.session.config && state.session.config.userRole === 'client';
      chatInput.placeholder = isClientMode
        ? T('輸入你作為客戶的提問或異議（Enter 發送，Shift+Enter 換行）...')
        : T('輸入你作為業務員的回覆（Enter 發送，Shift+Enter 換行）...');
    }
    var voiceBtn = $('btn-voice-input');
    if (voiceBtn) voiceBtn.title = T('語音輸入');
    var voiceLangSel = $('voice-lang-select');
    if (voiceLangSel && VoiceEngine) {
      var curVLang = VoiceEngine.getVoiceLang();
      voiceLangSel.innerHTML = VoiceEngine.VOICE_LANGS.map(function (vl) {
        return '<option value="' + vl.id + '"' + (vl.id === curVLang ? ' selected' : '') + '>' + escapeHtml(T(vl.shortLabel)) + '</option>';
      }).join('');
      voiceLangSel.title = T('語音輸入語言（粵語 / 普通話 / 國語）');
    }

    updateEngineBadge();
  }

  function updateEngineBadge() {
    var settings = AIEngine.getSettings();
    var active = AIEngine.isAIActive();
    var dot = $('engine-status-dot');
    var label = $('engine-status-text');
    if (active) {
      dot.classList.add('ai');
      label.textContent = settings.provider === 'gemini'
        ? T('Gemini AI 模式')
        : (settings.provider === 'qwen' ? T('Qwen Audio 4 Live') : T('AI API 模式'));
    } else {
      dot.classList.remove('ai');
      label.textContent = T('離線模式');
    }
  }

  function getSessionAvatar() {
    if (!Avatars || !Avatars.getAvatar) return { id: 'boss_m', gender: 'm', label: '', roleHint: '' };
    var id = (state.session && state.session.config && state.session.config.avatarId) ||
      (state.config && state.config.avatarId) ||
      Avatars.getDefaultAvatarForBackground((state.session && state.session.config && state.session.config.background) || (state.config && state.config.background));
    return Avatars.getAvatar(id);
  }

  function syncVoiceToAvatar(av) {
    if (!VoiceEngine || !av || !VoiceEngine.matchVoiceToGender) return;
    var cur = VoiceEngine.getClientVoice();
    var matched = VoiceEngine.matchVoiceToGender(cur, av.gender);
    if (matched !== cur) {
      VoiceEngine.setClientVoice(matched);
      var sel = $('client-voice-select');
      if (sel) sel.value = matched;
    }
  }

  function destroyAvatarController() {
    if (state.avatarCtrl) {
      try { state.avatarCtrl.destroy(); } catch (e) { /* ignore */ }
      state.avatarCtrl = null;
    }
    state.avatarDrawerOpen = false;
  }

  function ensureAvatarController() {
    if (!AvatarEngine || !Avatars) return null;
    var canvas = $('client-avatar-canvas');
    if (!canvas) return null;
    if (!state.avatarCtrl) {
      state.avatarCtrl = AvatarEngine.createController(canvas);
    }
    return state.avatarCtrl;
  }

  function syncAvatarStage() {
    var session = state.session;
    if (!session || !Avatars) return;
    var avatarId = (session.config && session.config.avatarId) || Avatars.getDefaultAvatarForBackground(session.config.background);
    var av = Avatars.getAvatar(avatarId);
    var ctrl = ensureAvatarController();
    var isUserClient = session.config && session.config.userRole === 'client';
    var isSpeakingNow = Boolean(state.speakingMsgIndex >= 0 || state.liveStatus === 'speaking');
    var moodText = session.currentMood || '思考';

    if (ctrl) {
      ctrl.setAvatar(av.id);
      ctrl.setMood(moodText);
      if (state.liveSession) {
        ctrl.setCallState(state.liveStatus === 'speaking' ? 'speaking' : 'listening');
      } else if (isSpeakingNow) {
        ctrl.setCallState('speaking');
      } else if (session.started) {
        ctrl.setCallState('listening');
      } else {
        ctrl.setCallState('standby');
      }
      ctrl.setSpeaking(isSpeakingNow);
    }

    var stPill = $('avatar-status-pill');
    if (stPill) {
      stPill.classList.toggle('speaking', isSpeakingNow);
      stPill.classList.toggle('listening', !isSpeakingNow && Boolean(session.started || state.liveSession));
      stPill.textContent = isSpeakingNow
        ? T('說話中')
        : state.liveSession
          ? T('視訊通話中')
          : session.started
            ? T('在線傾聽中')
            : T('待命中');
    }

    var moodPill = $('avatar-mood-pill');
    if (moodPill) {
      var mCls = (moodText === '認同' || moodText === '鬆動') ? 'emerald' : (moodText === '反感' || moodText === '防備') ? 'danger' : (moodText === '疑惑' || moodText === '冷淡') ? 'amber' : 'slate';
      moodPill.className = 'chip ' + mCls;
      moodPill.textContent = T(moodText);
    }

    var nameEl = $('avatar-hud-name');
    if (nameEl) {
      nameEl.textContent = isUserClient ? T('港灣資深業務員（AI）') : T(session.config.clientName || av.label);
    }
    var subEl = $('avatar-hud-sub');
    if (subEl) {
      subEl.textContent = isUserClient ? T('MDRT 示範顧問') : T(av.roleHint);
    }
    var waveEl = $('avatar-wave');
    if (waveEl) waveEl.classList.toggle('active', isSpeakingNow);

    var drawer = $('avatar-quick-drawer');
    if (drawer) {
      drawer.classList.toggle('hidden', !state.avatarDrawerOpen);
      if (state.avatarDrawerOpen) {
        drawer.innerHTML = Avatars.AVATARS.map(function (item) {
          var sel = item.id === av.id;
          return (
            '<button type="button" class="avatar-drawer-item' + (sel ? ' selected' : '') + '" data-quick-avatar="' + escapeHtml(item.id) + '">' +
              '<img src="' + escapeHtml(item.closedSrc) + '" alt="' + escapeHtml(T(item.label)) + '" />' +
              '<span>' + escapeHtml(T(item.label.split('・')[0])) + '</span>' +
            '</button>'
          );
        }).join('');
        var qBtns = drawer.querySelectorAll('[data-quick-avatar]');
        for (var i = 0; i < qBtns.length; i++) {
          qBtns[i].addEventListener('click', function () {
            var prevAv = getSessionAvatar();
            var nextId = this.getAttribute('data-quick-avatar');
            var nextAv = Avatars.getAvatar(nextId);
            var genderChanged = Boolean(prevAv && nextAv && prevAv.gender !== nextAv.gender);
            session.config.avatarId = nextId;
            state.config.avatarId = nextId;
            state.avatarDrawerOpen = false;
            syncVoiceToAvatar(nextAv);
            if (VoiceEngine && VoiceEngine.isSpeaking && VoiceEngine.isSpeaking()) {
              VoiceEngine.stopSpeaking();
              state.speakingMsgIndex = -1;
            }
            var wasInLive = Boolean(state.liveSession);
            syncAvatarStage();
            if (!session.started) renderChatMessagesOnly();
            else renderChatMessagesOnly();
            if (wasInLive && genderChanged) {
              stopLiveCall(false);
              startLiveCall();
            }
            showToast(nextAv.gender === 'f' ? '已切換為女性形象與女聲' : '已切換為男性形象與男聲');
          });
        }
      }
    }
  }

  // ==================== View Switcher ====================
  function switchView(viewName) {
    if (viewName !== 'chat') {
      clearHandsFreeTimer();
      stopLiveCall(false);
      stopActiveVoice(true);
      if (VoiceEngine && VoiceEngine.stopSpeaking) VoiceEngine.stopSpeaking();
      state.speakingMsgIndex = -1;
      destroyAvatarController();
    }
    if (viewName !== 'cases') {
      stopCaseVoiceRecording(true);
    }
    state.view = viewName;
    var views = ['setup', 'chat', 'report', 'cases', 'history'];
    for (var i = 0; i < views.length; i++) {
      var v = views[i];
      $('view-' + v).classList.toggle('hidden', v !== viewName);
      var tab = $('tab-' + v);
      if (tab) {
        tab.classList.toggle('active', v === viewName);
        if (v === 'chat' && state.session) tab.classList.remove('hidden');
        if (v === 'report' && state.currentReport) tab.classList.remove('hidden');
      }
    }

    if (viewName === 'setup') renderSetupView();
    if (viewName === 'chat') renderChatView();
    if (viewName === 'report') renderReportView();
    if (viewName === 'cases') renderCasesView();
    if (viewName === 'history') renderHistoryView();
    window.scrollTo(0, 0);
  }

  // ==================== View 1: Setup ====================
  function getDefaultAvatarForGender(gender) {
    return String(gender || '').toLowerCase() === 'f' ? 'mom_f' : 'boss_m';
  }

  function ensureCustomBgDraft() {
    if (!state.config.customBackground || typeof state.config.customBackground !== 'object') {
      state.config.customBackground = {
        label: '',
        age: '',
        family: '',
        assets: '',
        painPoint: '',
        health: '',
        existingCover: '',
        residencyFunds: '',
        defaultNameMainland: '',
        defaultNameHK: '',
        gender: 'm'
      };
    }
    return state.config.customBackground;
  }

  function populateCustomBgForm(bg) {
    var src = bg || {};
    var setVal = function (id, v) {
      var el = $(id);
      if (el) el.value = v !== undefined && v !== null ? String(v) : '';
    };
    setVal('cbg-label', src.label || '');
    setVal('cbg-age', src.age || '');
    setVal('cbg-family', src.family || '');
    setVal('cbg-assets', src.assets || '');
    setVal('cbg-pain', src.painPoint || '');
    setVal('cbg-health', src.health || '');
    setVal('cbg-cover', src.existingCover || '');
    setVal('cbg-residency', src.residencyFunds || '');
    setVal('cbg-default-name', src.defaultNameMainland || src.defaultName || src.defaultNameHK || '');
    var gEl = $('cbg-gender');
    if (gEl) gEl.value = String(src.gender || '').toLowerCase() === 'f' ? 'f' : 'm';
  }

  function readCustomBgForm() {
    var getVal = function (id) {
      var el = $(id);
      return el ? String(el.value || '').trim() : '';
    };
    var defName = getVal('cbg-default-name');
    var gEl = $('cbg-gender');
    var gender = (gEl && gEl.value === 'f') ? 'f' : 'm';
    return {
      label: getVal('cbg-label'),
      age: getVal('cbg-age').replace(/[^\d]/g, '').slice(0, 3),
      family: getVal('cbg-family'),
      assets: getVal('cbg-assets'),
      painPoint: getVal('cbg-pain'),
      health: getVal('cbg-health'),
      existingCover: getVal('cbg-cover'),
      residencyFunds: getVal('cbg-residency'),
      defaultNameMainland: defName,
      defaultNameHK: defName,
      gender: gender
    };
  }

  function renderSetupView() {
    // 1. Presets grid (built-in + custom)
    var customPresets = Presets.loadCustomPresets();
    var allPresets = Presets.QUICK_PRESETS.concat(customPresets);
    var grid = $('presets-grid');
    grid.innerHTML = allPresets.map(function (p) {
      var selected = state.selectedPresetId === p.id;
      var mod = Knowledge.getModule(p.config.primaryModule);
      var attitude = Presets.findById(Presets.ATTITUDES, p.config.attitude);
      var tagClass = p.tagColor || 'gold';
      return (
        '<button type="button" class="preset-card' + (selected ? ' selected' : '') + '" data-preset-id="' + escapeHtml(p.id) + '">' +
        (p.isCustom ? '<span class="preset-delete-btn" data-delete-preset="' + escapeHtml(p.id) + '" title="' + escapeHtml(T('刪除')) + '">×</span>' : '') +
        '<div class="preset-card-top">' +
        '<span class="chip ' + escapeHtml(tagClass) + '">' + escapeHtml(T(p.tag)) + '</span>' +
        '</div>' +
        '<div class="preset-title">' + escapeHtml(T(p.title)) + '</div>' +
        '<div class="preset-desc">' + escapeHtml(T(p.desc)) + '</div>' +
        '<div class="preset-footer">' +
        '<span>' + escapeHtml(T(mod.shortName)) + '</span>' +
        '<span>' + escapeHtml(T(attitude.label)) + ' · ' + escapeHtml(T(p.config.mode === 'exam' ? '考試' : '訓練')) + '</span>' +
        '</div>' +
        '</button>'
      );
    }).join('');

    var cards = grid.querySelectorAll('.preset-card');
    for (var i = 0; i < cards.length; i++) {
      cards[i].addEventListener('click', function (ev) {
        var delBtn = ev.target.closest('[data-delete-preset]');
        if (delBtn) {
          ev.stopPropagation();
          var delId = delBtn.getAttribute('data-delete-preset');
          Presets.deleteCustomPreset(delId);
          if (state.selectedPresetId === delId) state.selectedPresetId = '';
          showToast('已刪除自訂預設');
          renderSetupView();
          return;
        }
        var pid = this.getAttribute('data-preset-id');
        var found = allPresets.filter(function (x) { return x.id === pid; })[0];
        if (found) {
          state.selectedPresetId = found.id;
          state.config = JSON.parse(JSON.stringify(found.config));
          if (Avatars && !state.config.avatarId) {
            state.config.avatarId = Avatars.getDefaultAvatarForBackground(state.config.background);
          }
          if (Avatars && state.config.avatarId) {
            syncVoiceToAvatar(Avatars.getAvatar(state.config.avatarId));
          }
          renderSetupView();
          showToast('已套用預設：' + found.title);
        }
      });
    }

    // 2. Inputs
    if (!state.config.userRole) state.config.userRole = 'agent';
    $('cfg-client-name').value = T(state.config.clientName || '');
    $('cfg-background-note').value = T(state.config.backgroundNote || '');

    // Role selector pills (我是誰 / 電腦是誰)
    if (Presets.USER_ROLES && $('cfg-role-group')) {
      var curRoleObj = Presets.findById(Presets.USER_ROLES, state.config.userRole);
      $('cfg-role-desc').textContent = T(curRoleObj.desc);
      $('cfg-role-group').innerHTML = Presets.USER_ROLES.map(function (r) {
        return '<button type="button" class="pill-btn' + (state.config.userRole === r.id ? ' active' : '') + '" data-user-role="' + r.id + '">' + escapeHtml(T(r.label)) + '</button>';
      }).join('');
      bindPillGroup('cfg-role-group', 'data-user-role', function (val) {
        state.config.userRole = val === 'client' ? 'client' : 'agent';
        renderSetupView();
      });
    }

    // Dialect pills
    $('cfg-dialect-group').innerHTML = Presets.DIALECTS.map(function (d) {
      return '<button type="button" class="pill-btn' + (state.config.dialect === d.id ? ' active' : '') + '" data-dialect="' + d.id + '">' + escapeHtml(T(d.shortLabel)) + '</button>';
    }).join('');
    bindPillGroup('cfg-dialect-group', 'data-dialect', function (val) {
      state.config.dialect = val;
      var bg = Presets.resolveBackground ? Presets.resolveBackground(state.config) : Presets.findById(Presets.BACKGROUNDS, state.config.background);
      // Update default name gently if still matching either default
      if (state.config.clientName === bg.defaultNameMainland || state.config.clientName === bg.defaultNameHK) {
        state.config.clientName = val === 'hk' ? bg.defaultNameHK : bg.defaultNameMainland;
      }
      state.selectedPresetId = '';
      renderSetupView();
    });

    // Attitude pills
    var curAtt = Presets.findById(Presets.ATTITUDES, state.config.attitude);
    $('cfg-attitude-desc').textContent = T(curAtt.shortDesc);
    $('cfg-attitude-group').innerHTML = Presets.ATTITUDES.map(function (a) {
      return '<button type="button" class="pill-btn' + (state.config.attitude === a.id ? ' active' : '') + '" data-attitude="' + a.id + '">' + escapeHtml(T(a.label)) + '</button>';
    }).join('');
    bindPillGroup('cfg-attitude-group', 'data-attitude', function (val) {
      state.config.attitude = val;
      state.selectedPresetId = '';
      renderSetupView();
    });

    // Interest pills
    var curInt = Presets.findById(Presets.INTEREST_LEVELS, state.config.interest);
    $('cfg-interest-desc').textContent = T(curInt.shortDesc);
    $('cfg-interest-group').innerHTML = Presets.INTEREST_LEVELS.map(function (item) {
      return '<button type="button" class="pill-btn' + (state.config.interest === item.id ? ' active' : '') + '" data-interest="' + item.id + '">' + escapeHtml(T(item.label)) + '</button>';
    }).join('');
    bindPillGroup('cfg-interest-group', 'data-interest', function (val) {
      state.config.interest = val;
      state.selectedPresetId = '';
      renderSetupView();
    });

    // Background select (built-in + saved custom + inline custom option)
    var savedCustomBgs = Presets.loadCustomBackgrounds ? Presets.loadCustomBackgrounds() : [];
    var customBgId = Presets.CUSTOM_BACKGROUND_ID || '__custom__';
    var builtInOpts = Presets.BACKGROUNDS.map(function (b) {
      return '<option value="' + b.id + '"' + (state.config.background === b.id ? ' selected' : '') + '>' + escapeHtml(T(b.label)) + '（' + escapeHtml(T(b.family)) + '）</option>';
    }).join('');
    var customSavedOpts = savedCustomBgs.length > 0
      ? '<optgroup label="' + escapeHtml(T('我的自訂客戶背景')) + '">' + savedCustomBgs.map(function (b) {
          var meta = b.age ? (b.age + T(' 歲')) : b.family;
          return '<option value="' + escapeHtml(b.id) + '"' + (state.config.background === b.id ? ' selected' : '') + '>★ ' + escapeHtml(b.label) + (meta ? '（' + escapeHtml(meta) + '）' : '') + '</option>';
        }).join('') + '</optgroup>'
      : '';
    $('cfg-background').innerHTML =
      '<optgroup label="' + escapeHtml(T('內建常見客戶背景')) + '">' + builtInOpts + '</optgroup>' +
      customSavedOpts +
      '<option value="' + customBgId + '"' + (state.config.background === customBgId ? ' selected' : '') + '>' + escapeHtml(T('✏️ 自訂客戶背景（手動輸入）')) + '</option>';

    var selectedSavedBg = null;
    for (var sbi = 0; sbi < savedCustomBgs.length; sbi++) {
      if (savedCustomBgs[sbi].id === state.config.background) {
        selectedSavedBg = savedCustomBgs[sbi];
        break;
      }
    }
    var savedBar = $('custom-bg-saved-bar');
    if (savedBar) {
      savedBar.classList.toggle('hidden', !selectedSavedBg || Boolean(state.editingCustomBgId));
    }

    var isPanelOpen = state.config.background === customBgId || Boolean(state.editingCustomBgId);
    var cbgPanel = $('custom-bg-panel');
    if (cbgPanel) {
      cbgPanel.classList.toggle('hidden', !isPanelOpen);
      if (isPanelOpen) {
        var draft = ensureCustomBgDraft();
        populateCustomBgForm(draft);
        var pTitle = $('custom-bg-panel-title');
        if (pTitle) {
          pTitle.textContent = state.editingCustomBgId ? T('編輯自訂客戶背景') : T('自訂客戶背景設定');
        }
        var saveBgBtn = $('btn-save-custom-bg');
        if (saveBgBtn) {
          saveBgBtn.textContent = state.editingCustomBgId ? T('💾 更新此自訂背景') : T('💾 儲存為可重用背景選項');
        }
        var cancelEditBtn = $('btn-cancel-edit-custom-bg');
        if (cancelEditBtn) {
          cancelEditBtn.classList.toggle('hidden', !state.editingCustomBgId);
        }
      }
    }

    // Primary module select
    $('cfg-primary-module').innerHTML = Knowledge.MODULES.map(function (m) {
      return '<option value="' + m.id + '"' + (state.config.primaryModule === m.id ? ' selected' : '') + '>[' + escapeHtml(T(m.category)) + '] ' + escapeHtml(T(m.name)) + '</option>';
    }).join('');

    // Secondary module select
    $('cfg-secondary-module').innerHTML =
      '<option value="">' + escapeHtml(T('不額外搭配（專注單一模組）')) + '</option>' +
      Knowledge.MODULES.map(function (m) {
        if (m.id === state.config.primaryModule) return '';
        return '<option value="' + m.id + '"' + (state.config.secondaryModule === m.id ? ' selected' : '') + '>[' + escapeHtml(T(m.category)) + '] ' + escapeHtml(T(m.shortName)) + '</option>';
      }).join('');

    // Mode pills (free-flow natural conversation, no rigid 5/6/7 turn caps)
    $('cfg-mode-group').innerHTML = [
      { id: 'training', label: '訓練模式・含提示與心理分析' },
      { id: 'exam', label: '考試模式・隱藏提示與心理分析' }
    ].map(function (m) {
      return '<button type="button" class="pill-btn' + (state.config.mode === m.id ? ' active' : '') + '" data-mode="' + m.id + '">' + escapeHtml(T(m.label)) + '</button>';
    }).join('');
    bindPillGroup('cfg-mode-group', 'data-mode', function (val) {
      state.config.mode = val;
      renderSetupView();
    });

    // Photorealistic Avatar picker gallery
    var avatarGrid = $('cfg-avatar-grid');
    if (avatarGrid && Avatars && Avatars.AVATARS) {
      if (!state.config.avatarId) {
        state.config.avatarId = Avatars.getDefaultAvatarForBackground(state.config.background);
      }
      var curAv = Avatars.getAvatar(state.config.avatarId);
      var avDesc = $('cfg-avatar-desc');
      if (avDesc) avDesc.textContent = T(curAv.label) + '（' + T(curAv.roleHint) + '）';
      avatarGrid.innerHTML = Avatars.AVATARS.map(function (av) {
        var sel = av.id === state.config.avatarId;
        var parts = av.label.split('・');
        return (
          '<button type="button" class="avatar-pick-card' + (sel ? ' selected' : '') + '" data-avatar-id="' + escapeHtml(av.id) + '">' +
            '<img class="avatar-pick-img" src="' + escapeHtml(av.closedSrc) + '" alt="' + escapeHtml(T(av.label)) + '" />' +
            '<div class="avatar-pick-name">' + escapeHtml(T(parts[0] || av.label)) + '</div>' +
            '<div class="avatar-pick-role">' + escapeHtml(T(parts[1] || av.roleHint)) + '</div>' +
          '</button>'
        );
      }).join('');
      var avBtns = avatarGrid.querySelectorAll('[data-avatar-id]');
      for (var ai = 0; ai < avBtns.length; ai++) {
        avBtns[ai].addEventListener('click', function () {
          var nextId = this.getAttribute('data-avatar-id');
          state.config.avatarId = nextId;
          if (Avatars) syncVoiceToAvatar(Avatars.getAvatar(nextId));
          renderSetupView();
        });
      }
    }

    syncSetupWizardUI();
  }

  function syncSetupWizardUI() {
    var step = Math.max(1, Math.min(4, Number(state.setupStep) || 1));
    state.setupStep = step;
    var panes = document.querySelectorAll('.setup-step-pane');
    for (var i = 0; i < panes.length; i++) {
      var pStep = Number(panes[i].getAttribute('data-setup-step'));
      panes[i].classList.toggle('hidden', pStep !== step);
    }
    var btns = document.querySelectorAll('[data-goto-step]');
    for (var j = 0; j < btns.length; j++) {
      var bStep = Number(btns[j].getAttribute('data-goto-step'));
      btns[j].classList.toggle('active', bStep === step);
      btns[j].classList.toggle('done', bStep < step);
    }
    var counter = $('setup-step-counter');
    if (counter) {
      counter.textContent = T('第 ') + step + ' / 4 ' + T('頁');
    }
    renderSetupLiveSummaries();
  }

  function setSetupStep(stepNum) {
    var next = Math.max(1, Math.min(4, Number(stepNum) || 1));
    // Capture custom background draft values if leaving step 2
    if (state.setupStep === 2 && (state.config.background === (Presets.CUSTOM_BACKGROUND_ID || '__custom__') || state.editingCustomBgId)) {
      state.config.customBackground = readCustomBgForm();
    }
    state.setupStep = next;
    syncSetupWizardUI();
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
  }

  function renderSetupLiveSummaries() {
    var pMod = Knowledge.getModule(state.config.primaryModule);
    var sMod = state.config.secondaryModule ? Knowledge.getModule(state.config.secondaryModule) : null;
    if (sMod && sMod.id === pMod.id) sMod = null;
    var modeLabel = state.config.mode === 'exam' ? T('考試模式（隱藏提示與心理分析）') : T('訓練模式（含提示與心理分析）');

    var modBox = $('setup-module-preview');
    if (modBox && pMod) {
      var qCount = (pMod.qaScenarios ? pMod.qaScenarios.length : 0) + (sMod && sMod.qaScenarios ? sMod.qaScenarios.length : 0);
      modBox.innerHTML =
        '<div class="setup-summary-title">' + escapeHtml(T('已選模組預覽')) + '</div>' +
        '<div class="setup-summary-chips">' +
          '<span class="chip crimson">' + escapeHtml(T(pMod.category)) + '・' + escapeHtml(T(pMod.shortName)) + '</span>' +
          (sMod ? '<span class="chip gold">＋ ' + escapeHtml(T(sMod.shortName)) + '</span>' : '') +
          '<span class="chip emerald">' + escapeHtml(T('共 ') + qCount + T(' 組實戰題')) + '</span>' +
          '<span class="chip slate">' + escapeHtml(modeLabel) + '</span>' +
        '</div>' +
        (pMod.description ? '<div class="setup-summary-desc">' + escapeHtml(T(pMod.description)) + '</div>' : '');
    }

    var revBox = $('setup-review-summary');
    if (revBox) {
      var roleObj = Presets.findById(Presets.USER_ROLES, state.config.userRole || 'agent');
      var bgObj = Presets.resolveBackground ? Presets.resolveBackground(state.config) : Presets.findById(Presets.BACKGROUNDS, state.config.background);
      var attObj = Presets.findById(Presets.ATTITUDES, state.config.attitude);
      var intObj = Presets.findById(Presets.INTEREST_LEVELS, state.config.interest);
      var diaObj = Presets.findById(Presets.DIALECTS, state.config.dialect);
      var avObj = Avatars && Avatars.getAvatar ? Avatars.getAvatar(state.config.avatarId) : null;
      var cName = String(state.config.clientName || bgObj.defaultNameMainland || '客戶').trim();
      var bgLabel = bgObj.label + (bgObj.age ? ('（' + bgObj.age + T(' 歲') + '）') : '');
      revBox.innerHTML =
        '<div class="setup-summary-title">' + escapeHtml(T('本場模擬設定總覽')) + '</div>' +
        '<div class="setup-summary-chips">' +
          '<span class="chip crimson">' + escapeHtml(T(roleObj.shortLabel)) + '</span>' +
          '<span class="chip gold">' + escapeHtml(T(cName)) + '・' + escapeHtml(T(bgLabel)) + '</span>' +
          '<span class="chip">' + escapeHtml(T(attObj.label)) + ' / ' + escapeHtml(T(intObj.label)) + '</span>' +
          '<span class="chip slate">' + escapeHtml(T(diaObj.shortLabel)) + '</span>' +
          '<span class="chip crimson">' + escapeHtml(T(pMod.shortName)) + (sMod ? ' ＋ ' + escapeHtml(T(sMod.shortName)) : '') + '</span>' +
          '<span class="chip emerald">' + escapeHtml(modeLabel) + '</span>' +
          (avObj ? '<span class="chip slate">' + escapeHtml(T('形象：') + T(avObj.label)) + '</span>' : '') +
        '</div>';
    }
  }

  function bindPillGroup(containerId, attr, onSelect) {
    var btns = $(containerId).querySelectorAll('[' + attr + ']');
    for (var i = 0; i < btns.length; i++) {
      btns[i].addEventListener('click', function () {
        onSelect(this.getAttribute(attr));
      });
    }
  }

  // ==================== Start Session (Standby Ready -> Explicit Begin) ====================
  function startNewSession() {
    var customBgId = Presets.CUSTOM_BACKGROUND_ID || '__custom__';
    if (state.config.background === customBgId || state.editingCustomBgId) {
      state.config.customBackground = readCustomBgForm();
    } else if (Presets.resolveBackground) {
      var curResolved = Presets.resolveBackground(state.config);
      if (curResolved && curResolved.isCustom) {
        state.config.customBackground = JSON.parse(JSON.stringify(curResolved));
      }
    }
    var resolvedBg = Presets.resolveBackground ? Presets.resolveBackground(state.config) : Presets.findById(Presets.BACKGROUNDS, state.config.background);
    var defaultName = state.config.dialect === 'hk' ? resolvedBg.defaultNameHK : resolvedBg.defaultNameMainland;
    state.config.clientName = $('cfg-client-name').value.trim() || defaultName || '客戶';
    state.config.backgroundNote = $('cfg-background-note').value.trim();
    state.config.turnCount = 0; // Unlimited natural free-flow conversation

    var session = OfflineEngine.createSession(state.config);
    session.engineMode = AIEngine.isAIActive() ? 'ai' : 'offline';
    session.started = false;
    session.conversationMode = null;

    state.session = session;
    state.currentReport = null;
    state.hintRevealedForTurn = -1;
    state.isBusy = false;
    state.liveDisconnected = false;
    switchView('chat');
  }

  function beginConversation() {
    if (VoiceEngine && VoiceEngine.unlockAudio) VoiceEngine.unlockAudio();
    var session = state.session;
    if (!session || session.started || state.isBusy) return;
    session.started = true;
    session.conversationMode = 'turn';
    state.liveDisconnected = false;

    if (session.engineMode === 'ai' && AIEngine.generateOpeningTurn) {
      state.isBusy = true;
      renderChatView();
      AIEngine.generateOpeningTurn(session, I18n.getLang())
        .then(function (op) {
          session.currentMood = op.mood || session.currentMood;
          session.currentFeeling = op.feeling || session.currentFeeling;
          session.messages.push({
            role: 'client',
            content: op.reply,
            stage: op.stage || 'opening',
            mood: op.mood,
            feeling: op.feeling,
            timestamp: new Date().toISOString()
          });
          state.isBusy = false;
          renderChatView();
          if (VoiceEngine && VoiceEngine.getAutoSpeak()) speakClientMessage(0);
        })
        .catch(function () {
          var fallbackOpen = OfflineEngine.getOpeningMessage(session);
          session.messages.push({
            role: 'client',
            content: fallbackOpen,
            stage: 'opening',
            timestamp: new Date().toISOString()
          });
          state.isBusy = false;
          renderChatView();
          if (VoiceEngine && VoiceEngine.getAutoSpeak()) speakClientMessage(0);
        });
      return;
    }

    var opening = OfflineEngine.getOpeningMessage(session);
    session.messages.push({
      role: 'client',
      content: opening,
      stage: session.plan[0] ? session.plan[0].scenario.stage : 'opening',
      timestamp: new Date().toISOString()
    });
    state.isBusy = false;
    renderChatView();
    if (VoiceEngine && VoiceEngine.getAutoSpeak()) {
      speakClientMessage(0);
    }
  }

  function formatSeconds(sec) {
    var s = Math.max(0, Number(sec) || 0);
    var m = Math.floor(s / 60);
    var r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  }

  function speakClientMessage(msgIndex) {
    if (VoiceEngine && VoiceEngine.unlockAudio) VoiceEngine.unlockAudio();
    if (!VoiceEngine || !state.session || !state.session.messages[msgIndex]) return;
    // Never fire turn-based TTS inside locked Live Phone Call mode
    if (state.session.conversationMode === 'live') return;
    var msg = state.session.messages[msgIndex];
    if (msg.role !== 'client') return;

    if (state.speakingMsgIndex === msgIndex && VoiceEngine.isSpeaking()) {
      VoiceEngine.stopSpeaking();
      state.speakingMsgIndex = -1;
      renderChatMessagesOnly();
      return;
    }

    state.speakingMsgIndex = msgIndex;
    renderChatMessagesOnly();
    var activeAv = getSessionAvatar();
    VoiceEngine.speak(T(msg.content), {
      dialect: state.session.config.dialect,
      attitude: state.session.config.attitude,
      mood: msg.mood || state.session.currentMood,
      clientName: state.session.config.clientName,
      gender: activeAv ? activeAv.gender : '',
      voiceId: VoiceEngine.matchVoiceToGender
        ? VoiceEngine.matchVoiceToGender(VoiceEngine.getClientVoice(), activeAv ? activeAv.gender : '')
        : VoiceEngine.getClientVoice(),
      onLoading: function (isLoading) {
        state.loadingSpeechMsgIndex = isLoading ? msgIndex : (state.loadingSpeechMsgIndex === msgIndex ? -1 : state.loadingSpeechMsgIndex);
        renderChatMessagesOnly();
      },
      onFallback: function (reason) {
        var shortMsg = String(reason || '').replace(/\{[\s\S]*/, '').trim().slice(0, 36);
        showToast(T('AI 真人語音暫不可用，已自動切換標準語音') + (shortMsg ? '（' + shortMsg + '）' : ''));
      },
      onStart: function () {
        state.loadingSpeechMsgIndex = -1;
        state.speakingMsgIndex = msgIndex;
        renderChatMessagesOnly();
        syncAvatarStage();
      },
      onEnd: function () {
        if (state.loadingSpeechMsgIndex === msgIndex) state.loadingSpeechMsgIndex = -1;
        if (state.speakingMsgIndex === msgIndex) {
          state.speakingMsgIndex = -1;
          renderChatMessagesOnly();
        }
        syncAvatarStage();
        if (
          VoiceEngine &&
          VoiceEngine.getHandsFreeMode &&
          VoiceEngine.getHandsFreeMode() &&
          !state.handsFreeSuppressed &&
          state.view === 'chat' &&
          state.session &&
          !state.session.isComplete &&
          !state.liveSession &&
          !state.isBusy &&
          !state.isRecording
        ) {
          clearHandsFreeTimer();
          state.handsFreeTimer = setTimeout(function () {
            state.handsFreeTimer = null;
            if (
              VoiceEngine.getHandsFreeMode() &&
              state.view === 'chat' &&
              state.session &&
              !state.session.isComplete &&
              !state.liveSession &&
              !state.isBusy &&
              !state.isRecording &&
              !state.handsFreeSuppressed
            ) {
              toggleVoiceInput();
            }
          }, 280);
        }
      },
      onError: function (code, detail) {
        if (state.loadingSpeechMsgIndex === msgIndex) state.loadingSpeechMsgIndex = -1;
        if (state.speakingMsgIndex === msgIndex) {
          state.speakingMsgIndex = -1;
          renderChatMessagesOnly();
        }
        var extra = detail ? '（' + String(detail).slice(0, 48) + '）' : '';
        if (code === 'autoplay') {
          showToast('瀏覽器攔截自動播放，請點一下訊息旁的「朗讀」按鈕');
        } else if (code === 'audio-silent') {
          showToast('語音音軌為靜音，請檢查網路或切換其他真人聲後重試');
        } else {
          showToast(T('真人語音暫無法連線（已停用機器人聲），請點訊息旁「朗讀」重試') + extra);
        }
      }
    });
  }

  function testAudioOutput() {
    if (!VoiceEngine) return;
    if (VoiceEngine.unlockAudio) VoiceEngine.unlockAudio();
    var tone = VoiceEngine.playTestTone ? VoiceEngine.playTestTone() : { ok: false, reason: 'unavailable' };
    var dialect = (state.session && state.session.config && state.session.config.dialect) || state.config.dialect || 'mainland';
    var sampleText = dialect === 'hk'
      ? '你好，呢度係真人語音測試，而家聽得清楚嗎？'
      : '你好，这是真人语音测试，现在听得清楚吗？';
    var activeAv = getSessionAvatar();
    var engineLabel = '';
    showToast(tone.ok ? '已發出提示音，正在測試真人語音...' : '正在測試真人語音...');
    VoiceEngine.speak(sampleText, {
      dialect: dialect,
      attitude: 'proactive',
      mood: '自然親切',
      clientName: (state.session && state.session.config && state.session.config.clientName) || state.config.clientName || '客戶',
      gender: activeAv ? activeAv.gender : '',
      voiceId: VoiceEngine.matchVoiceToGender
        ? VoiceEngine.matchVoiceToGender(VoiceEngine.getClientVoice(), activeAv ? activeAv.gender : '')
        : VoiceEngine.getClientVoice(),
      onEngine: function (info) {
        if (info && info.engine) {
          engineLabel = info.engine + (info.voice ? ' / ' + info.voice : '');
        }
      },
      onFallback: function (reason) {
        var shortMsg = String(reason || '').replace(/\{[\s\S]*/, '').trim().slice(0, 36);
        showToast(T('AI 真人語音暫不可用，已自動切換標準語音') + (shortMsg ? '（' + shortMsg + '）' : ''));
      },
      onStart: function () {
        showToast(T('✓ 測試成功：已播放提示音與真人聲') + (engineLabel ? '（' + engineLabel + '）' : ''));
        syncAvatarStage();
      },
      onEnd: function () {
        syncAvatarStage();
      },
      onError: function (code, detail) {
        var extra = detail ? '（' + String(detail).slice(0, 48) + '）' : '';
        if (code === 'autoplay') {
          showToast('瀏覽器攔截自動播放，請再點一次「測試聲音」按鈕');
        } else if (code === 'audio-silent') {
          showToast('測試音軌為靜音，請檢查系統輸出裝置與音量');
        } else {
          showToast(T('真人語音測試失敗') + extra);
        }
      }
    });
  }

  function renderChatMessagesOnly() {
    var session = state.session;
    if (!session) return;
    var msgBox = $('chat-messages');
    if (!msgBox) return;

    // Standby Ready Card before user explicitly presses Start
    if (!session.started && session.messages.length === 0 && !state.liveSession) {
      var isUserClientReady = session.config && session.config.userRole === 'client';
      var cName = T((session.config && session.config.clientName) || '客戶');
      var roleChip = isUserClientReady
        ? (T('你：客戶（') + cName + T('） ⇄ AI：港灣資深業務員'))
        : (T('你：業務員 ⇄ AI：客戶（') + cName + T('）'));
      var curVoiceId = VoiceEngine ? VoiceEngine.getClientVoice() : 'auto';
      var voiceLabel = T('✨ 自動真人發聲（優先 AI 真人情感聲）');
      if (VoiceEngine && VoiceEngine.CLIENT_VOICES) {
        for (var vi = 0; vi < VoiceEngine.CLIENT_VOICES.length; vi++) {
          if (VoiceEngine.CLIENT_VOICES[vi].id === curVoiceId) {
            voiceLabel = T(VoiceEngine.CLIENT_VOICES[vi].label);
            break;
          }
        }
      }
      var autoSpeakLabel = (VoiceEngine && VoiceEngine.getAutoSpeak()) ? T('朗讀：開') : T('朗讀：關');
      var handsFreeLabel = (VoiceEngine && VoiceEngine.getHandsFreeMode && VoiceEngine.getHandsFreeMode()) ? T('免按鍵：開') : T('免按鍵：關');

      msgBox.innerHTML =
        '<div class="chat-ready-card">' +
          '<div class="chat-ready-badge">' + escapeHtml(T('準備就緒・尚未開始')) + '</div>' +
          '<h3 class="chat-ready-title">' + escapeHtml(T('請先確認上方設定，再按下開始')) + '</h3>' +
          '<p class="chat-ready-desc">' + escapeHtml(T('你可以先在上方調整「角色分配、客戶人聲、朗讀開關」與下方「免按鍵連續對談」，全部設定好後再選擇開始方式：')) + '</p>' +
          '<div class="chat-ready-summary">' +
            '<span class="chip crimson">' + escapeHtml(roleChip) + '</span>' +
            '<span class="chip">' + escapeHtml(voiceLabel) + '</span>' +
            '<span class="chip slate">' + escapeHtml(autoSpeakLabel) + '</span>' +
            '<span class="chip slate">' + escapeHtml(handsFreeLabel) + '</span>' +
          '</div>' +
          '<div class="chat-ready-actions">' +
            '<button type="button" class="btn btn-primary btn-lg" id="btn-begin-chat">' + escapeHtml(T('💬 開始輪流語音／文字對話（適合長段發言）')) + '</button>' +
            '<button type="button" class="btn btn-lg live-call-btn" id="btn-begin-live-call">' + escapeHtml(T('📞 開始真人即時通話（零延遲真人原聲）')) + '</button>' +
          '</div>' +
          '<div class="chat-ready-lock-note">' + escapeHtml(T('開始後本輪將鎖定所選模式與角色，避免中途誤切換；結束本輪對話後即可重新選擇。')) + '</div>' +
        '</div>';

      var bChat = $('btn-begin-chat');
      if (bChat) bChat.addEventListener('click', beginConversation);
      var bLive = $('btn-begin-live-call');
      if (bLive) bLive.addEventListener('click', startLiveCall);
      return;
    }

    var prevScroll = msgBox.scrollTop;
    var atBottom = msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight < 60;

    var isUserClient = session.config && session.config.userRole === 'client';
    var html = session.messages.map(function (m, idx) {
      var isClient = m.role === 'client';
      var sender = isClient
        ? (isUserClient ? T('港灣資深業務員（AI）') : T('客戶（') + T(session.config.clientName) + T('）'))
        : (isUserClient ? T('客戶（你・') + T(session.config.clientName) + T('）') : T('業務員（你）'));
      var audioRowHtml = '';
      if (isClient) {
        var isThisLoading = state.loadingSpeechMsgIndex === idx;
        var isThisSpeaking = state.speakingMsgIndex === idx && !isThisLoading;
        var speakBtnLabel = isThisLoading ? T('⏳ 合成真人聲...') : (isThisSpeaking ? T('⏹ 停止朗讀') : T('🔊 朗讀'));
        audioRowHtml =
          '<div class="msg-audio-row">' +
            '<button type="button" class="msg-speak-btn' + (isThisSpeaking ? ' speaking' : '') + '" data-speak-idx="' + idx + '">' +
              escapeHtml(speakBtnLabel) +
            '</button>' +
          '</div>';
      }
      var pillHtml = '';
      if (!isClient && session.config.mode === 'training' && m.evalSummary) {
        var es = m.evalSummary;
        var pCls = es.redFlag ? 'danger' : es.isAiReaction ? (es.delta > 0 ? 'good' : es.delta < 0 ? 'warn' : '') : (es.score >= 70 ? 'good' : es.score < 50 ? 'warn' : '');
        var pText = es.redFlag
          ? T('⚠ 觸發合規紅線：') + T(es.redFlag)
          : es.isAiReaction
            ? T('客戶感受：') + T(es.mood || '思考') + '（' + T('信任度 ') + (es.delta >= 0 ? '+' : '') + es.delta + '）'
            : T('即時回饋：本輪 ') + es.score + T(' 分 · 命中 ') + es.matched + '/' + es.total + T(' 要點');
        pillHtml = '<div class="msg-feedback-pill ' + pCls + '">' + escapeHtml(pText) + '</div>';
      }
      return (
        '<div class="msg-row ' + (isClient ? 'client' : 'user') + (m.streaming ? ' streaming' : '') + '">' +
          '<div class="msg-sender">' + escapeHtml(sender) + '</div>' +
          '<div class="msg-bubble">' + escapeHtml(isClient ? T(m.content) : m.content) + '</div>' +
          audioRowHtml +
          pillHtml +
        '</div>'
      );
    }).join('');

    if (state.isBusy) {
      var busySender = isUserClient ? T('港灣資深業務員（AI）') : T('客戶（') + T(session.config.clientName) + T('）');
      html += '<div class="msg-row client"><div class="msg-sender">' + escapeHtml(busySender) + '</div><div class="msg-bubble typing-bubble"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></div></div>';
    }
    msgBox.innerHTML = html;

    var speakBtns = msgBox.querySelectorAll('[data-speak-idx]');
    for (var i = 0; i < speakBtns.length; i++) {
      speakBtns[i].addEventListener('click', function () {
        speakClientMessage(Number(this.getAttribute('data-speak-idx')));
      });
    }

    if (atBottom) msgBox.scrollTop = msgBox.scrollHeight;
    else msgBox.scrollTop = prevScroll;
  }

  // ==================== View 2: Chat ====================
  function renderChatView() {
    var session = state.session;
    if (!session) {
      switchView('setup');
      return;
    }

    // Persona card
    var initials = String(T(session.config.clientName || '客')).slice(0, 1);
    var trustClass = session.trust < 38 ? 'low' : session.trust < 65 ? 'mid' : 'high';
    var curStage = session.isComplete
      ? 'closing'
      : (session.plan[session.currentTurnIndex] ? session.plan[session.currentTurnIndex].scenario.stage : 'opening');
    var curStageIdx = OfflineEngine.STAGE_ORDER.indexOf(curStage);

    var stageDotsHtml = OfflineEngine.STAGE_ORDER.map(function (st, idx) {
      var cls = idx < curStageIdx ? 'done' : idx === curStageIdx ? 'active' : '';
      return '<div class="stage-dot ' + cls + '">' + escapeHtml(T(OfflineEngine.STAGE_LABELS[st])) + '</div>';
    }).join('');

    $('chat-persona-card').innerHTML =
      '<div class="persona-header">' +
        '<div class="avatar-circle">' + escapeHtml(initials) + '</div>' +
        '<div>' +
          '<div class="persona-name">' + escapeHtml(T(session.config.clientName)) + '</div>' +
          '<div class="persona-sub">' + escapeHtml(T(session.background.label)) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="points-row">' +
        '<span class="chip crimson">' + escapeHtml(T(session.attitude.label)) + '</span>' +
        '<span class="chip">' + escapeHtml(T(session.interest.label)) + '</span>' +
        '<span class="chip slate">' + escapeHtml(T(session.config.dialect === 'hk' ? '香港粵語' : '內地普通話')) + '</span>' +
      '</div>' +
      '<div class="persona-meta-list">' +
        (session.background.age ? '<div class="persona-meta-row"><strong>' + escapeHtml(T('年齡：')) + '</strong>' + escapeHtml(String(session.background.age) + T(' 歲')) + '</div>' : '') +
        '<div class="persona-meta-row"><strong>' + escapeHtml(T('家庭：')) + '</strong>' + escapeHtml(T(session.background.family)) + '</div>' +
        '<div class="persona-meta-row"><strong>' + escapeHtml(T('資產：')) + '</strong>' + escapeHtml(T(session.background.assets)) + '</div>' +
        '<div class="persona-meta-row"><strong>' + escapeHtml(T('痛點：')) + '</strong>' + escapeHtml(T(session.background.painPoint)) + '</div>' +
        (session.config.backgroundNote && session.config.backgroundNote !== session.background.painPoint ? '<div class="persona-meta-row"><strong>' + escapeHtml(T('補充：')) + '</strong>' + escapeHtml(T(session.config.backgroundNote)) + '</div>' : '') +
        (session.background.health ? '<div class="persona-meta-row"><strong>' + escapeHtml(T('健康：')) + '</strong>' + escapeHtml(T(session.background.health)) + '</div>' : '') +
        (session.background.existingCover ? '<div class="persona-meta-row"><strong>' + escapeHtml(T('現有／競品：')) + '</strong>' + escapeHtml(T(session.background.existingCover)) + '</div>' : '') +
        (session.background.residencyFunds ? '<div class="persona-meta-row"><strong>' + escapeHtml(T('身份／資金：')) + '</strong>' + escapeHtml(T(session.background.residencyFunds)) + '</div>' : '') +
      '</div>' +
      '<div class="trust-block">' +
        '<div class="trust-label-row">' +
          '<span>' + escapeHtml(T('客戶信任度／意向值')) + '</span>' +
          '<span>' + session.trust + ' / 100</span>' +
        '</div>' +
        '<div class="progress-track"><div class="progress-fill ' + trustClass + '" style="width:' + session.trust + '%"></div></div>' +
        '<div class="stage-steps">' + stageDotsHtml + '</div>' +
      '</div>';

    // Topbar
    var topicName = T(session.primaryModule.shortName) + (session.secondaryModule ? ' ＋ ' + T(session.secondaryModule.shortName) : '');
    $('chat-topic-title').textContent = topicName;
    $('chat-engine-subtitle').textContent = session.engineMode === 'ai'
      ? T('真 AI 自然真人對話（') + AIEngine.getSettings().model + T('）・不限輪數')
      : T('離線模擬引擎（依手冊動態反應）・建議填入 AI Key 獲得真人級自由攻防');

    var userMsgCount = session.messages.filter(function (m) { return m.role === 'user'; }).length;
    var displayTurn = userMsgCount + (session.shouldEnd ? 0 : 1);
    $('chat-turn-badge').textContent = !session.started
      ? T('準備中（待開始）')
      : (T('第 ') + Math.max(1, displayTurn) + T(' 輪對話'));

    // Live Client Feeling Card (Training Mode only)
    var feelingCard = $('chat-feeling-card');
    var showFeeling = session.config.mode === 'training' && Boolean(session.currentFeeling);
    if (feelingCard) {
      feelingCard.classList.toggle('hidden', !showFeeling);
      if (showFeeling) {
        var mMood = session.currentMood || '思考';
        var mCls = (mMood === '認同' || mMood === '鬆動') ? 'emerald' : (mMood === '反感' || mMood === '防備') ? 'danger' : (mMood === '疑惑' || mMood === '冷淡') ? 'amber' : 'slate';
        feelingCard.innerHTML =
          '<div class="feeling-card-head">' +
            '<span>' + escapeHtml(T('客戶心理與即時反應')) + '</span>' +
            '<span class="chip ' + mCls + '">' + escapeHtml(T(mMood)) + '</span>' +
          '</div>' +
          '<div class="feeling-card-body">' + escapeHtml(T(session.currentFeeling)) + '</div>';
      }
    }

    // Hint card (training mode)
    var showHintCard = session.config.mode === 'training';
    $('chat-hint-card').classList.toggle('hidden', !showHintCard);
    if (showHintCard) {
      var curScenario = OfflineEngine.getCurrentScenario(session);
      var hintText = session.engineMode === 'ai'
        ? T('對話策略：1. 先針對客戶剛才的疑問直接回應（或先問清背景/需求）；2. 用手冊數據與比喻說服；3. 嚴守反返佣、如實申報與保證/非保證邊界。')
        : (curScenario ? T(curScenario.hint) : T('你可以繼續補充總結或點擊「結束對話並立即評分」查看完整報告。'));
      var revealed = state.hintRevealedForTurn === session.currentTurnIndex;
      $('chat-hint-body').textContent = hintText;
      $('chat-hint-body').classList.toggle('hidden', !revealed);
      $('btn-toggle-hint').textContent = revealed ? T('收起提示') : T('查看提示');
    }

    renderChatCasesCard(session);

    // Client voice selector in topbar
    var clientVoiceSel = $('client-voice-select');
    if (clientVoiceSel && VoiceEngine && VoiceEngine.CLIENT_VOICES) {
      var curCV = VoiceEngine.getClientVoice();
      clientVoiceSel.innerHTML = VoiceEngine.CLIENT_VOICES.map(function (cv) {
        return '<option value="' + cv.id + '"' + (cv.id === curCV ? ' selected' : '') + '>' + escapeHtml(T(cv.label)) + '</option>';
      }).join('');
      clientVoiceSel.title = T('選擇客戶人聲（粵語 / 普通話神經語音）');
    }

    var roleBtn = $('btn-switch-role');
    var isUserClientView = session.config && session.config.userRole === 'client';
    var isLockedRound = Boolean(session.started);
    if (roleBtn) {
      roleBtn.classList.toggle('client-role', isUserClientView);
      roleBtn.classList.toggle('locked', isLockedRound);
      var roleLabel = isUserClientView ? T('🎭 你：客戶 ⇄ AI：業務員') : T('🎭 你：業務員 ⇄ AI：客戶');
      roleBtn.textContent = isLockedRound ? ('🔒 ' + roleLabel) : roleLabel;
      roleBtn.title = isLockedRound
        ? T('本輪對話已鎖定角色，請結束本輪對話後再切換')
        : T('點擊切換你與電腦的角色');
    }
    var chatInputEl = $('chat-input');
    if (chatInputEl) {
      chatInputEl.placeholder = !session.started
        ? T('請先確認上方設定，並點擊中央「開始輪流語音／文字對話」或「開始真人即時通話」...')
        : isUserClientView
          ? T('輸入你作為客戶的提問或異議（Enter 發送，Shift+Enter 換行）...')
          : T('輸入你作為業務員的回覆（Enter 發送，Shift+Enter 換行）...');
    }

    var liveCallBtn = $('btn-live-call');
    if (liveCallBtn) {
      var isLiveMode = session.conversationMode === 'live';
      var isTurnMode = session.conversationMode === 'turn';
      liveCallBtn.classList.toggle('active', Boolean(state.liveSession));
      liveCallBtn.classList.toggle('locked', isLockedRound);
      liveCallBtn.disabled = false;
      if (isLiveMode) {
        liveCallBtn.textContent = T('🔒 真人即時通話模式');
        liveCallBtn.title = T('本輪已鎖定真人即時通話模式，結束本輪後可切換');
      } else if (isTurnMode) {
        liveCallBtn.textContent = T('🔒 輪流對話模式');
        liveCallBtn.title = T('本輪已鎖定輪流對話模式，結束本輪後可切換');
      } else {
        liveCallBtn.textContent = T('📞 真人即時通話');
        liveCallBtn.title = T('開啟零延遲雙工真人即時通話');
      }
    }

    var ttsBtn = $('btn-toggle-tts');
    if (ttsBtn && VoiceEngine) {
      var autoSpeak = VoiceEngine.getAutoSpeak();
      ttsBtn.classList.toggle('active', autoSpeak);
      ttsBtn.classList.toggle('muted', !autoSpeak);
      ttsBtn.textContent = autoSpeak ? T('🔊 客戶朗讀：開') : T('🔇 客戶朗讀：關');
    }

    // Voice toolbar status
    var autoSendChk = $('chk-auto-send-voice');
    if (autoSendChk && VoiceEngine) autoSendChk.checked = VoiceEngine.getAutoSendVoice();
    var handsFreeChk = $('chk-hands-free');
    if (handsFreeChk && VoiceEngine && VoiceEngine.getHandsFreeMode) {
      handsFreeChk.checked = VoiceEngine.getHandsFreeMode();
    }
    var capBadge = $('voice-cap-badge');
    if (capBadge && VoiceEngine) {
      var caps = VoiceEngine.getCapabilities();
      if (LiveEngine && LiveEngine.isSupported && LiveEngine.isSupported() && !session.started) {
        capBadge.textContent = T('📞 已就緒：可選擇「輪流 AI 真人聲」或「零延遲即時通話」');
      } else if (AIEngine.isAIActive()) {
        capBadge.textContent = T('✨ 輪流模式已啟用：AI 真人情感發聲（已停用機器聲）');
      } else if (caps.neuralTts) {
        capBadge.textContent = T('✓ 真人神經語音已就緒（已停用機器聲）');
      } else {
        capBadge.textContent = T('提示：填入 AI Key 或啟動本地伺服器可啟用真人發聲');
      }
    }

    // Messages
    renderChatMessagesOnly();

    // Non-blocking suggestion banner: keep input strictly HIDDEN in locked Live mode!
    var showBanner = Boolean(session.shouldEnd || session.isComplete);
    $('chat-complete-bar').classList.toggle('hidden', !showBanner);
    var hideInputArea = Boolean(session.conversationMode === 'live' || state.liveSession || (session.engineMode === 'offline' && session.isComplete));
    $('chat-input-toolbar').classList.toggle('hidden', hideInputArea);
    $('chat-input-area').classList.toggle('hidden', hideInputArea);
    if (showBanner) {
      $('chat-complete-text').textContent = session.engineMode === 'ai'
        ? T('客戶已表達收尾意向！你仍可繼續追問挽回，或隨時點擊右側生成評分報告。')
        : T('本輪手冊題庫已對話完成！點擊右側按鈕生成 5 維度評分與逐輪改善報告。');
    }

    var standby = !session.started && !state.liveSession;
    $('btn-send-msg').disabled = state.isBusy || standby;
    $('chat-input').disabled = state.isBusy || standby;
    $('btn-finish-chat').disabled = state.isBusy || standby;

    // Voice input button is disabled while in Standby until user explicitly presses Start
    var voiceBtn = $('btn-voice-input');
    voiceBtn.disabled = standby;
    voiceBtn.classList.toggle('recording', state.isRecording);
    voiceBtn.title = standby ? T('請先點擊「開始模擬對話」') : (state.isRecording ? T('點擊停止錄音') : T('語音輸入'));
    syncAvatarStage();
    renderLiveCallBar();
    renderVoiceStatusBar();
  }

  function handleSendMessage() {
    if (VoiceEngine && VoiceEngine.unlockAudio) VoiceEngine.unlockAudio();
    if (state.isBusy || !state.session || state.session.isComplete) return;
    if (!state.session.started) {
      showToast('請先點擊「開始模擬對話」正式開始');
      return;
    }
    stopActiveVoice(true);
    var input = $('chat-input');
    var text = input.value.trim();
    if (!text) return;

    var session = state.session;
    var usedHint = state.hintRevealedForTurn === session.currentTurnIndex;
    input.value = '';
    input.style.height = 'auto';

    if (session.engineMode === 'ai' && AIEngine.isAIActive()) {
      // In AI Mode, check ONLY global compliance red flags immediately (never show fake static 0/4!)
      var globalFlags = OfflineEngine.checkGlobalRedFlags ? OfflineEngine.checkGlobalRedFlags(text) : [];
      var userMsgObj = {
        role: 'user',
        content: text,
        timestamp: new Date().toISOString(),
        evalSummary: globalFlags.length > 0 ? { redFlag: globalFlags[0].label } : null
      };
      session.messages.push(userMsgObj);
      // Keep a silent offline fallback evaluation only in case AI report call fails later
      var curScenario = OfflineEngine.getCurrentScenario(session);
      var backupEval = curScenario ? OfflineEngine.evaluateTurn(curScenario, text, session.config, usedHint) : null;
      if (backupEval) {
        backupEval.turnNumber = session.evaluations.length + 1;
        backupEval.clientPrompt = session.messages.length >= 2 ? session.messages[session.messages.length - 2].content : '';
        session.evaluations.push(backupEval);
      }
      state.isBusy = true;
      renderChatView();

      AIEngine.sendChatTurn(session, text, I18n.getLang())
        .then(function (res) {
          session.trust = Math.max(5, Math.min(100, session.trust + res.trustDelta));
          session.currentMood = res.mood || session.currentMood;
          session.currentFeeling = res.feeling || session.currentFeeling;
          session.shouldEnd = Boolean(res.shouldEnd);
          if (!userMsgObj.evalSummary) {
            userMsgObj.evalSummary = { isAiReaction: true, mood: res.mood, delta: res.trustDelta };
          }
          session.messages.push({
            role: 'client',
            content: res.reply,
            stage: res.stage,
            mood: res.mood,
            feeling: res.feeling,
            timestamp: new Date().toISOString()
          });
          var newAiIdx = session.messages.length - 1;
          session.currentTurnIndex += 1;
          state.isBusy = false;
          renderChatView();
          if (VoiceEngine && VoiceEngine.getAutoSpeak()) speakClientMessage(newAiIdx);
        })
        .catch(function (err) {
          var reason = err && err.message ? '（' + err.message.slice(0, 60) + '）' : '';
          showToast('AI 連線異常' + reason + '，已自動切換為離線引擎繼續練習');
          session.engineMode = 'offline';
          session.messages.pop();
          if (backupEval) session.evaluations.pop();
          state.isBusy = false;
          runOfflineTurn(session, text, usedHint);
        });
      return;
    }

    runOfflineTurn(session, text, usedHint);
  }

  function runOfflineTurn(session, text, usedHint) {
    var result = OfflineEngine.processUserReply(session, text, usedHint);
    var ev = result.evaluation;
    session.messages.push({
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
      evalSummary: ev ? {
        score: ev.turnScore,
        matched: ev.matchedPoints.length,
        total: ev.matchedPoints.length + ev.missedPoints.length,
        redFlag: ev.triggeredRedFlags[0] ? ev.triggeredRedFlags[0].label : ''
      } : null
    });

    state.isBusy = true;
    renderChatView();

    setTimeout(function () {
      session.messages.push({
        role: 'client',
        content: result.clientReply,
        stage: session.plan[session.currentTurnIndex] ? session.plan[session.currentTurnIndex].scenario.stage : 'closing',
        timestamp: new Date().toISOString()
      });
      var newIdx = session.messages.length - 1;
      state.isBusy = false;
      renderChatView();
      if (VoiceEngine && VoiceEngine.getAutoSpeak()) {
        speakClientMessage(newIdx);
      }
      if (!session.isComplete && $('chat-input')) {
        $('chat-input').focus();
      }
    }, 320);
  }

  function finishAndScoreSession() {
    if (state.isBusy) {
      showToast('正在生成評分報告，請稍候...');
      return;
    }
    clearHandsFreeTimer();
    stopLiveCall(false);
    stopActiveVoice(true);
    var session = state.session;
    if (!session) return;
    var hasUserMessage = (session.messages || []).some(function (m) { return m.role === 'user'; });
    if ((session.evaluations || []).length === 0 && !hasUserMessage) {
      session.conversationMode = '';
      session.started = false;
      state.liveDisconnected = false;
      renderChatView();
      showToast('本輪尚無對話紀錄，已結束通話並返回待命狀態');
      return;
    }

    // Backfill evaluations from user messages (e.g. Live Call turns) if missing
    if ((session.evaluations || []).length === 0 && hasUserMessage) {
      var msgs = session.messages || [];
      for (var i = 0; i < msgs.length; i++) {
        if (msgs[i].role === 'user') {
          var sc = OfflineEngine.getCurrentScenario(session) || (session.plan[0] && session.plan[0].scenario);
          if (sc) {
            var ev = OfflineEngine.evaluateTurn(sc, msgs[i].content, session.config, false);
            ev.turnNumber = session.evaluations.length + 1;
            ev.clientPrompt = i > 0 ? msgs[i - 1].content : '';
            session.evaluations.push(ev);
          }
        }
      }
    }

    if (session.engineMode === 'ai' && AIEngine.isAIActive()) {
      state.isBusy = true;
      showToast('AI 正在根據 54 頁手冊進行深度逐輪評分...');
      renderChatView();
      AIEngine.generateAIReport(session, I18n.getLang()).then(function (report) {
        state.isBusy = false;
        state.currentReport = report;
        saveReportToHistory(report);
        switchView('report');
      }).catch(function () {
        state.isBusy = false;
        var fallbackReport = OfflineEngine.generateReport(session);
        state.currentReport = fallbackReport;
        saveReportToHistory(fallbackReport);
        switchView('report');
      });
    } else {
      var report = OfflineEngine.generateReport(session);
      state.currentReport = report;
      saveReportToHistory(report);
      switchView('report');
    }
  }

  // ==================== SVG Radar Chart ====================
  function buildRadarSvg(dimensions) {
    var w = 380;
    var h = 300;
    var cx = 190;
    var cy = 154;
    var rMax = 88;
    var n = dimensions.length;

    function polar(angleIdx, ratio) {
      var angle = (Math.PI * 2 * angleIdx) / n - Math.PI / 2;
      return {
        x: cx + Math.cos(angle) * rMax * ratio,
        y: cy + Math.sin(angle) * rMax * ratio
      };
    }

    var rings = [0.25, 0.5, 0.75, 1].map(function (ratio) {
      var pts = dimensions.map(function (_, i) {
        var p = polar(i, ratio);
        return p.x.toFixed(1) + ',' + p.y.toFixed(1);
      }).join(' ');
      return '<polygon points="' + pts + '" fill="' + (ratio === 1 ? '#FCFAF6' : 'none') + '" stroke="#DDD3C2" stroke-width="1"/>';
    }).join('');

    var axes = dimensions.map(function (_, i) {
      var p = polar(i, 1);
      return '<line x1="' + cx + '" y1="' + cy + '" x2="' + p.x.toFixed(1) + '" y2="' + p.y.toFixed(1) + '" stroke="#DDD3C2" stroke-width="1"/>';
    }).join('');

    var dataPts = dimensions.map(function (d, i) {
      var p = polar(i, Math.max(0.05, d.score / 100));
      return p.x.toFixed(1) + ',' + p.y.toFixed(1);
    }).join(' ');

    var dataDots = dimensions.map(function (d, i) {
      var p = polar(i, Math.max(0.05, d.score / 100));
      return '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="4.5" fill="#8B1D24" stroke="#FFFFFF" stroke-width="1.5"/>';
    }).join('');

    var labels = dimensions.map(function (d, i) {
      var p = polar(i, 1.24);
      var anchor = Math.abs(p.x - cx) < 18 ? 'middle' : (p.x > cx ? 'start' : 'end');
      var shortLbl = T(String(d.label || '').replace(/[與与].*/, ''));
      return '<text x="' + p.x.toFixed(1) + '" y="' + (p.y + 4).toFixed(1) + '" text-anchor="' + anchor + '" font-size="12" font-weight="700" fill="#374151">' + escapeHtml(shortLbl) + ' ' + d.score + '</text>';
    }).join('');

    return (
      '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%; max-width:360px; height:auto;" aria-label="Five dimension radar chart">' +
        rings + axes +
        '<polygon points="' + dataPts + '" fill="rgba(139, 29, 36, 0.22)" stroke="#8B1D24" stroke-width="2.2"/>' +
        dataDots + labels +
      '</svg>'
    );
  }

  // ==================== View 3: Report ====================
  function renderReportView() {
    var report = state.currentReport;
    if (!report) {
      switchView('setup');
      return;
    }

    var circumference = 2 * Math.PI * 62;
    var dashOffset = circumference * (1 - Math.max(0, Math.min(100, report.totalScore)) / 100);
    var cfg = report.configSummary || {};
    var redFlags = report.redFlagSummary || [];

    var fallbackHtml = report.fallbackReason
      ? '<div class="report-fallback-banner">' + escapeHtml(T(report.fallbackReason)) + '</div>'
      : '';

    var redFlagHtml = redFlags.length === 0
      ? '<div class="redflag-panel clean">✓ ' + escapeHtml(T('合規紅線檢查通過：本場對話零違規（無承諾返佣、無教唆隱瞞病史、無誇大保證）。')) + '</div>'
      : (
          '<div class="redflag-panel alert">' +
            '<h3>⚠ ' + escapeHtml(T('合規紅線警示（共觸發 ')) + redFlags.length + escapeHtml(T(' 次）')) + '</h3>' +
            '<ul class="redflag-list">' +
              redFlags.map(function (rf) {
                return '<li><strong>' + escapeHtml(T('第 ')) + rf.turnNumber + escapeHtml(T(' 輪 — ')) + escapeHtml(T(rf.label)) + '（-' + rf.penalty + '）</strong>：' + escapeHtml(T(rf.reason)) + '</li>';
              }).join('') +
            '</ul>' +
          '</div>'
        );

    var dimBarsHtml = report.dimensions.map(function (d) {
      var barCls = d.score >= 80 ? 'high' : d.score >= 60 ? 'mid' : 'low';
      var pct = Math.round((d.weight || 0) * 100);
      return (
        '<div class="dim-bar-item">' +
          '<div class="dim-bar-head">' +
            '<span>' + escapeHtml(T(d.label)) + ' <span style="color:var(--hf-ink-light); font-weight:400;">(' + pct + '%)</span></span>' +
            '<span style="color:var(--hf-crimson-dark);">' + d.score + ' / 100</span>' +
          '</div>' +
          '<div class="progress-track"><div class="progress-fill ' + barCls + '" style="width:' + d.score + '%"></div></div>' +
          '<div class="dim-bar-desc">' + escapeHtml(T(d.desc)) + '</div>' +
        '</div>'
      );
    }).join('');

    var turnsHtml = (report.turnReviews || []).map(function (tr) {
      var scoreCls = tr.turnScore >= 80 ? 'emerald' : tr.turnScore >= 60 ? 'amber' : 'danger';
      var matchedHtml = (tr.matchedPoints || []).map(function (p) {
        return '<span class="chip emerald">✓ ' + escapeHtml(T(p)) + '</span>';
      }).join('');
      var missedHtml = (tr.missedPoints || []).map(function (p) {
        return '<span class="chip amber">○ ' + escapeHtml(T(p)) + '</span>';
      }).join('');
      var rfHtml = (tr.triggeredRedFlags || []).map(function (rf) {
        return '<span class="chip danger">⚠ ' + escapeHtml(T(rf.label)) + '</span>';
      }).join('');

      return (
        '<div class="turn-review-card">' +
          '<div class="turn-review-head">' +
            '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">' +
              '<strong>' + escapeHtml(T('第 ')) + tr.turnNumber + escapeHtml(T(' 輪')) + '</strong>' +
              '<span class="chip slate">' + escapeHtml(T(tr.stageLabel || '')) + '</span>' +
              (tr.usedHint ? '<span class="chip">' + escapeHtml(T('已查看錦囊')) + '</span>' : '') +
            '</div>' +
            '<span class="chip ' + scoreCls + '">' + escapeHtml(T('本輪得分：')) + tr.turnScore + '</span>' +
          '</div>' +
          '<div class="turn-quote-grid">' +
            '<div class="quote-box"><div class="quote-label">' + escapeHtml(T('客戶提問')) + '</div>' + escapeHtml(T(tr.clientPrompt || '')) + '</div>' +
            '<div class="quote-box user"><div class="quote-label">' + escapeHtml(T('你的回覆')) + '</div>' + escapeHtml(tr.userText || '') + '</div>' +
          '</div>' +
          '<div class="points-row">' + rfHtml + matchedHtml + missedHtml + '</div>' +
          '<div class="improvement-box"><strong>' + escapeHtml(T('改善建議：')) + '</strong>' + escapeHtml(T(tr.improvementTip || '')) + '</div>' +
          '<details class="std-details">' +
            '<summary>' + escapeHtml(T('展開查看《港灣手冊》標準參考話術')) + '</summary>' +
            '<div class="std-answer-body">' + escapeHtml(T(tr.standardAnswer || '')) + '</div>' +
          '</details>' +
        '</div>'
      );
    }).join('');

    $('view-report').innerHTML =
      fallbackHtml +
      '<div class="card report-hero">' +
        '<div class="score-ring-wrap">' +
          '<svg class="score-ring-svg" viewBox="0 0 150 150">' +
            '<circle cx="75" cy="75" r="62" fill="none" stroke="#ECE5DA" stroke-width="12"/>' +
            '<circle cx="75" cy="75" r="62" fill="none" stroke="#8B1D24" stroke-width="12" stroke-linecap="round" stroke-dasharray="' + circumference.toFixed(1) + '" stroke-dashoffset="' + dashOffset.toFixed(1) + '"/>' +
          '</svg>' +
          '<div class="score-ring-center">' +
            '<div class="score-big">' + report.totalScore + '</div>' +
            '<div class="score-grade">' + escapeHtml(T('等級 ')) + report.grade + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="report-summary">' +
          '<h2>' + escapeHtml(T(cfg.primaryModuleName || '模擬對話')) + (cfg.secondaryModuleName ? ' ＋ ' + escapeHtml(T(cfg.secondaryModuleName)) : '') + escapeHtml(T(' — 實戰評分報告')) + '</h2>' +
          '<p class="report-verdict">' + escapeHtml(T(report.verdict)) + '</p>' +
          '<div class="report-meta-row">' +
            '<span class="chip crimson">' + escapeHtml(T(cfg.clientName || '')) + '（' + escapeHtml(T(cfg.attitudeLabel || '')) + '）</span>' +
            '<span class="chip">' + escapeHtml(T('最終信任度：')) + report.finalTrust + '/100</span>' +
            '<span class="chip slate">' + escapeHtml(report.engineUsed === 'ai' ? T('AI 深度評分') : T('離線實戰評分')) + '</span>' +
            '<span class="chip slate">' + escapeHtml(T(cfg.mode === 'exam' ? '考試模式' : '訓練模式')) + '</span>' +
          '</div>' +
          '<div class="report-actions" style="margin-top:8px;">' +
            '<button type="button" class="btn btn-primary" id="btn-retry-same">' + escapeHtml(T('針對本場景再練一次')) + '</button>' +
            '<button type="button" class="btn btn-secondary" id="btn-new-client">' + escapeHtml(T('換新客戶與產品')) + '</button>' +
            '<button type="button" class="btn btn-gold" id="btn-copy-md">' + escapeHtml(T('複製 Markdown 報告')) + '</button>' +
            '<button type="button" class="btn btn-secondary" id="btn-print-pdf">' + escapeHtml(T('列印 / 另存 PDF')) + '</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      redFlagHtml +
      '<div class="card report-dimensions-grid">' +
        '<div class="radar-wrap">' + buildRadarSvg(report.dimensions) + '</div>' +
        '<div class="dim-bar-list">' + dimBarsHtml + '</div>' +
      '</div>' +
      '<div class="insights-grid">' +
        '<div class="card">' +
          '<h3 class="section-title" style="font-size:16px; color:var(--hf-emerald);">✓ ' + escapeHtml(T('本場做得好的亮點')) + '</h3>' +
          '<ul class="insight-list">' + (report.strengths || []).map(function (s) { return '<li>' + escapeHtml(T(s)) + '</li>'; }).join('') + '</ul>' +
        '</div>' +
        '<div class="card">' +
          '<h3 class="section-title" style="font-size:16px;">★ ' + escapeHtml(T('優先改善行動清單（Top 3）')) + '</h3>' +
          '<ul class="insight-list">' + (report.topImprovements || []).map(function (s) { return '<li>' + escapeHtml(T(s)) + '</li>'; }).join('') + '</ul>' +
        '</div>' +
      '</div>' +
      '<div class="section-header">' +
        '<h2 class="section-title">' + escapeHtml(T('逐輪對話覆盤與標準話術對照')) + '</h2>' +
      '</div>' +
      turnsHtml;

    $('btn-retry-same').addEventListener('click', startNewSession);
    $('btn-new-client').addEventListener('click', function () { switchView('setup'); });
    $('btn-print-pdf').addEventListener('click', function () { window.print(); });
    $('btn-copy-md').addEventListener('click', function () {
      var md = reportToMarkdown(report);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(md).then(function () {
          showToast('已複製 Markdown 評分報告！');
        }).catch(function () {
          fallbackCopy(md);
        });
      } else {
        fallbackCopy(md);
      }
    });
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); showToast('已複製 Markdown 評分報告！'); } catch (e) { showToast('複製失敗，請手動選取內容'); }
    document.body.removeChild(ta);
  }

  function reportToMarkdown(report) {
    var cfg = report.configSummary || {};
    var lines = [
      '# ' + T('港灣金融・模擬對話評分報告'),
      '',
      '- **' + T('場景模組') + '**：' + T(cfg.primaryModuleName || '') + (cfg.secondaryModuleName ? ' + ' + T(cfg.secondaryModuleName) : ''),
      '- **' + T('客戶設定') + '**：' + T(cfg.clientName || '') + ' / ' + T(cfg.attitudeLabel || '') + ' / ' + T(cfg.backgroundLabel || ''),
      '- **' + T('總分與等級') + '**：**' + report.totalScore + ' / 100（' + report.grade + '）**',
      '- **' + T('最終信任度') + '**：' + report.finalTrust + ' / 100',
      '- **' + T('總評') + '**：' + T(report.verdict),
      '',
      '## ' + T('五維度評分')
    ];
    report.dimensions.forEach(function (d) {
      lines.push('- ' + T(d.label) + '：' + d.score + '/100');
    });
    lines.push('', '## ' + T('優先改善清單'));
    (report.topImprovements || []).forEach(function (s, i) {
      lines.push((i + 1) + '. ' + T(s));
    });
    lines.push('', '## ' + T('逐輪覆盤'));
    (report.turnReviews || []).forEach(function (tr) {
      lines.push(
        '',
        '### ' + T('第 ') + tr.turnNumber + T(' 輪（') + T(tr.stageLabel || '') + '・' + tr.turnScore + T('分）'),
        '- **' + T('客戶') + '**：' + T(tr.clientPrompt || ''),
        '- **' + T('業務員') + '**：' + (tr.userText || ''),
        '- **' + T('改善建議') + '**：' + T(tr.improvementTip || ''),
        '- **' + T('標準參考') + '**：' + T(tr.standardAnswer || '')
      );
    });
    return lines.join('\n');
  }

  // ==================== View 4: Shared Case Library ====================
  function emptyCaseDraft() {
    return {
      title: '',
      author: '',
      moduleId: 'all',
      clientType: '',
      sourceType: state.caseInputMode || 'text',
      keyQuote: '',
      content: '',
      tags: ''
    };
  }

  function stopCaseVoiceRecording(cancelOnly) {
    if (state.caseVoiceSession) {
      var vs = state.caseVoiceSession;
      state.caseVoiceSession = null;
      try { vs.stop(Boolean(cancelOnly)); } catch (e) { /* ignore */ }
    }
    state.caseRecording = false;
    state.caseVoiceSeconds = 0;
  }

  function getModuleShortLabel(moduleId) {
    if (!moduleId || moduleId === 'all') return T('通用案例');
    var mod = Knowledge && Knowledge.getModule ? Knowledge.getModule(moduleId) : null;
    return mod ? T(mod.shortName) : T('通用案例');
  }

  function getCaseSourceLabel(sourceType) {
    if (sourceType === 'voice') return T('🎤 語音口述');
    if (sourceType === 'audio_file') return T('📁 語音檔案');
    if (sourceType === 'doc_file') return T('📄 PDF / PPTX 檔案');
    return T('✍️ 文字輸入');
  }

  function syncCaseDraftFromDOM() {
    var getV = function (id, fb) {
      var el = $(id);
      return el ? String(el.value || '') : (fb || '');
    };
    state.caseDraft = {
      title: getV('case-title', state.caseDraft.title),
      author: getV('case-author', state.caseDraft.author),
      moduleId: getV('case-module', state.caseDraft.moduleId || 'all'),
      clientType: getV('case-client-type', state.caseDraft.clientType),
      sourceType: state.caseDraft.sourceType || state.caseInputMode || 'text',
      keyQuote: getV('case-key-quote', state.caseDraft.keyQuote),
      content: getV('case-content', state.caseDraft.content),
      tags: getV('case-tags', state.caseDraft.tags)
    };
  }

  function startOrStopCaseVoiceRecording() {
    if (!VoiceEngine) return;
    if (state.caseRecording && state.caseVoiceSession) {
      syncCaseDraftFromDOM();
      state.caseTranscribing = true;
      var activeVs = state.caseVoiceSession;
      state.caseVoiceSession = null;
      state.caseRecording = false;
      activeVs.stop(false);
      renderCasesView();
      return;
    }
    syncCaseDraftFromDOM();
    state.caseDraft.sourceType = 'voice';
    var existing = String(state.caseDraft.content || '').trim();
    var vs = VoiceEngine.createSession();
    state.caseVoiceSession = vs;
    state.caseRecording = true;
    state.caseVoiceSeconds = 0;
    state.caseTranscribing = false;
    renderCasesView();
    vs.start({
      baseText: existing,
      autoVad: false,
      onStart: function () {
        state.caseRecording = true;
        renderCasesView();
      },
      onTick: function (sec) {
        state.caseVoiceSeconds = sec;
        var tEl = $('case-voice-timer');
        if (tEl) tEl.textContent = formatSeconds(sec);
      },
      onTranscribing: function () {
        state.caseRecording = false;
        state.caseTranscribing = true;
        renderCasesView();
      },
      onTranscript: function (fullText) {
        state.caseDraft.content = String(fullText || '').trim();
        state.caseDraft.sourceType = 'voice';
        var cEl = $('case-content');
        if (cEl) cEl.value = state.caseDraft.content;
      },
      onError: function (errInfo) {
        state.caseVoiceSession = null;
        state.caseRecording = false;
        state.caseTranscribing = false;
        showToast(T((errInfo && errInfo.title) || '語音錄製失敗'));
        renderCasesView();
      },
      onEnd: function (hasNewText) {
        state.caseVoiceSession = null;
        state.caseRecording = false;
        state.caseTranscribing = false;
        state.caseVoiceSeconds = 0;
        if (hasNewText) showToast('語音已轉為文字，請確認後儲存案例');
        renderCasesView();
      }
    });
  }

  function handleCaseDocFileUpload(file) {
    if (!file || !CaseLibrary || !CaseLibrary.extractDocumentFile) return;
    syncCaseDraftFromDOM();
    state.caseInputMode = 'doc_file';
    state.caseDraft.sourceType = 'doc_file';
    state.caseDocExtracting = true;
    state.caseDocStatus = '';
    renderCasesView();
    CaseLibrary.extractDocumentFile(file, I18n.getLang())
      .then(function (res) {
        state.caseDocExtracting = false;
        var txt = String((res && res.text) || '').trim();
        if (!txt) {
          var emptyMsg = (res && res.scanned)
            ? T('此 PDF 為純圖片掃描檔，請於右上角填入 Gemini API Key（支援 PDF 識別）或直接貼上文字')
            : T('未從檔案擷取到文字內容，請確認檔案內含可選取文字');
          state.caseDocStatus = '⚠ ' + emptyMsg;
          showToast(emptyMsg);
        } else {
          var prev = String(state.caseDraft.content || '').trim();
          state.caseDraft.content = prev ? (prev + '\n\n' + txt) : txt;
          if (!state.caseDraft.title) {
            state.caseDraft.title = String(file.name || '').replace(/\.(pdf|pptx)$/i, '').slice(0, 48);
          }
          var unitLabel = res.kind === 'pptx' ? T(' 張投影片') : T(' 頁');
          var truncNote = res.truncated ? T('（內容較長已擷取前段）') : '';
          var pageInfo = res.pages > 0 ? ('・' + res.pages + unitLabel) : '';
          state.caseDocStatus = T('✓ 已解析「') + String(file.name || '') + T('」') + pageInfo + truncNote + T(' — 請確認下方內容後按「儲存至共享案例庫」');
          showToast(T('✓ 檔案文字擷取完成') + pageInfo + truncNote);
        }
        renderCasesView();
        var titleEl = $('case-title');
        if (titleEl && txt && titleEl.scrollIntoView) {
          titleEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      })
      .catch(function (err) {
        state.caseDocExtracting = false;
        var detail = String((err && err.message) || err);
        state.caseDocStatus = '⚠ ' + T('檔案解析失敗：') + detail.slice(0, 160);
        showToast(T('檔案解析失敗：') + detail.slice(0, 90));
        renderCasesView();
      });
  }

  function renderCasesView() {
    var root = $('view-cases');
    if (!root || !CaseLibrary) return;

    var allCases = CaseLibrary.getCachedCases();
    var synced = CaseLibrary.isServerSynced();
    var draft = state.caseDraft || emptyCaseDraft();
    var mode = state.caseInputMode || 'text';
    var isEditing = Boolean(state.editingCaseId);

    var modOptions = '<option value="all"' + (draft.moduleId === 'all' ? ' selected' : '') + '>' + escapeHtml(T('通用案例（所有產品對話適用）')) + '</option>' +
      Knowledge.MODULES.map(function (m) {
        return '<option value="' + m.id + '"' + (draft.moduleId === m.id ? ' selected' : '') + '>[' + escapeHtml(T(m.category)) + '] ' + escapeHtml(T(m.shortName)) + '</option>';
      }).join('');

    var filterOptions = '<option value="all">' + escapeHtml(T('全部模組（') + allCases.length + '）') + '</option>' +
      Knowledge.MODULES.map(function (m) {
        return '<option value="' + m.id + '"' + (state.caseFilterModule === m.id ? ' selected' : '') + '>' + escapeHtml(T(m.shortName)) + '</option>';
      }).join('');

    var curVLang = VoiceEngine ? VoiceEngine.getVoiceLang() : 'zh-HK';
    var langOpts = (VoiceEngine && VoiceEngine.VOICE_LANGS ? VoiceEngine.VOICE_LANGS : [{ id: 'zh-HK', shortLabel: '粵' }, { id: 'zh-CN', shortLabel: '普' }, { id: 'zh-TW', shortLabel: '國' }])
      .map(function (vl) {
        return '<option value="' + vl.id + '"' + (vl.id === curVLang ? ' selected' : '') + '>' + escapeHtml(T(vl.shortLabel)) + '</option>';
      }).join('');

    var q = String(state.caseSearchQuery || '').trim().toLowerCase();
    var filtered = allCases.filter(function (c) {
      if (state.caseFilterModule && state.caseFilterModule !== 'all' && c.moduleId !== state.caseFilterModule) return false;
      if (q) {
        var hay = [c.title, c.author, c.clientType, c.keyQuote, c.content, (c.tags || []).join(' ')].join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    var voiceHtml = '';
    if (mode === 'voice') {
      voiceHtml =
        '<div class="case-voice-panel">' +
          '<div class="case-voice-toolbar">' +
            '<select id="case-voice-lang" class="voice-lang-select">' + langOpts + '</select>' +
            '<button type="button" class="btn btn-sm case-record-btn' + (state.caseRecording ? ' recording' : ' btn-primary') + '" id="btn-case-voice-toggle"' + (state.caseTranscribing ? ' disabled' : '') + '>' +
              escapeHtml(state.caseTranscribing ? T('⏳ 正在轉文字...') : (state.caseRecording ? T('⏹ 停止並轉文字') : T('🎤 開始口述錄製'))) +
            '</button>' +
            (state.caseRecording ? '<span class="chip crimson" id="case-voice-timer">' + formatSeconds(state.caseVoiceSeconds) + '</span>' : '') +
            '<span class="persona-sub">' + escapeHtml(T('支援粵語／普通話長段錄音，結束後會自動轉成下方案例內容')) + '</span>' +
          '</div>' +
        '</div>';
    } else if (mode === 'audio_file') {
      voiceHtml =
        '<div class="case-upload-zone">' +
          '<div class="case-voice-toolbar">' +
            '<select id="case-audio-lang" class="voice-lang-select">' + langOpts + '</select>' +
            '<input type="file" id="case-audio-file" class="case-upload-input" accept="audio/*,.mp3,.m4a,.wav,.webm,.ogg,.aac,.mp4"' + (state.caseTranscribing ? ' disabled' : '') + ' />' +
            (state.caseTranscribing ? '<span class="chip gold">' + escapeHtml(T('⏳ 正在辨識語音檔...')) + '</span>' : '') +
          '</div>' +
          '<span class="persona-sub">' + escapeHtml(T('支援 MP3 / M4A / WAV / WebM / OGG（最大 50MB），自動使用本地 Whisper 或 AI 轉文字')) + '</span>' +
        '</div>';
    } else if (mode === 'doc_file') {
      var docStatusHtml = state.caseDocStatus
        ? '<div class="persona-sub" style="margin-top:8px; padding:8px 10px; border-radius:8px; background:' + (state.caseDocStatus.indexOf('⚠') === 0 ? 'var(--hf-danger-soft)' : 'var(--hf-emerald-soft)') + '; color:' + (state.caseDocStatus.indexOf('⚠') === 0 ? 'var(--hf-danger)' : 'var(--hf-emerald)') + '; font-weight:600;">' + escapeHtml(state.caseDocStatus) + '</div>'
        : '';
      voiceHtml =
        '<div class="case-upload-zone" id="case-doc-dropzone" style="border:2px dashed rgba(139,29,36,0.28); border-radius:12px; padding:14px; background:#FDFBF7; transition:background 0.15s, border-color 0.15s;">' +
          '<div class="case-voice-toolbar" style="flex-wrap:wrap; gap:10px;">' +
            '<label class="btn btn-sm btn-primary" style="cursor:pointer; margin:0;' + (state.caseDocExtracting ? ' opacity:0.6; pointer-events:none;' : '') + '">' +
              escapeHtml(state.caseDocExtracting ? T('⏳ 正在解析檔案內容...') : T('📂 選擇 PDF / PPTX 檔案')) +
              '<input type="file" id="case-doc-file" class="case-upload-input" style="display:none;" accept=".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation"' + (state.caseDocExtracting ? ' disabled' : '') + ' />' +
            '</label>' +
            (state.caseDocExtracting ? '<span class="chip gold">' + escapeHtml(T('⏳ 正在解析檔案內容...')) + '</span>' : '<span class="persona-sub">' + escapeHtml(T('亦可直接將 PDF / PPTX 拖曳到此處')) + '</span>') +
          '</div>' +
          '<span class="persona-sub" style="display:block; margin-top:6px;">' + escapeHtml(T('支援 PDF 與 PowerPoint (.pptx) 簡報檔（最大 50MB），自動擷取頁數與投影片重點文字，擷取後可點「AI 一鍵整理」自動分類')) + '</span>' +
          docStatusHtml +
        '</div>';
    }

    var cardsHtml = filtered.length === 0
      ? '<div class="card empty-state" style="grid-column:1/-1;">' +
          '<h3 style="margin:0 0 6px; color:var(--hf-crimson-dark);">' + escapeHtml(allCases.length === 0 ? T('目前還沒有團隊共享案例') : T('找不到符合篩選條件的案例')) + '</h3>' +
          '<p style="margin:0;">' + escapeHtml(allCases.length === 0 ? T('在上方用文字、語音口述、語音檔或匯入 PDF／PPTX 分享第一個實戰案例，之後對話與評分就能自動引用！') : T('請調整篩選模組或關鍵字後再試。')) + '</p>' +
        '</div>'
      : filtered.map(function (c) {
          var tagsHtml = (c.tags || []).map(function (tg) {
            return '<span class="chip slate">#' + escapeHtml(tg) + '</span>';
          }).join('');
          return (
            '<article class="card case-item-card' + (c.enabled === false ? ' disabled' : '') + '">' +
              '<div class="case-item-head">' +
                '<h3 class="case-item-title">' + escapeHtml(c.title) + '</h3>' +
                '<span class="chip ' + (c.enabled === false ? 'slate' : 'emerald') + '">' + escapeHtml(c.enabled === false ? T('已停用') : T('對話引用中')) + '</span>' +
              '</div>' +
              '<div class="case-item-meta">' +
                '<span class="chip crimson">' + escapeHtml(getModuleShortLabel(c.moduleId)) + '</span>' +
                '<span class="chip">' + escapeHtml(getCaseSourceLabel(c.sourceType)) + '</span>' +
                (c.clientType ? '<span class="chip gold">' + escapeHtml(c.clientType) + '</span>' : '') +
                (c.author ? '<span class="chip slate">' + escapeHtml(T('分享人：') + c.author) + '</span>' : '') +
                tagsHtml +
              '</div>' +
              (c.keyQuote ? '<div class="case-quote-box">「' + escapeHtml(c.keyQuote) + '」</div>' : '') +
              (c.content ? '<div class="case-item-content">' + escapeHtml(c.content) + '</div>' : '') +
              '<div class="case-card-actions">' +
                '<button type="button" class="btn btn-sm btn-secondary" data-case-toggle="' + escapeHtml(c.id) + '">' + escapeHtml(c.enabled === false ? T('啟用引用') : T('暫停引用')) + '</button>' +
                '<div style="display:flex; gap:6px;">' +
                  '<button type="button" class="btn btn-sm btn-secondary" data-case-edit="' + escapeHtml(c.id) + '">' + escapeHtml(T('✏️ 編輯')) + '</button>' +
                  '<button type="button" class="btn btn-sm btn-danger-ghost" data-case-del="' + escapeHtml(c.id) + '">' + escapeHtml(T('🗑 刪除')) + '</button>' +
                '</div>' +
              '</div>' +
            '</article>'
          );
        }).join('');

    root.innerHTML =
      '<div class="cases-hero">' +
        '<div>' +
          '<h1 class="section-title" style="font-size:24px; margin:0 0 6px;">' + escapeHtml(T('團隊案例共享庫')) + '</h1>' +
          '<p class="section-desc" style="margin:0;">' + escapeHtml(T('支援文字、即時語音口述、語音檔（MP3/M4A/WAV）與匯入 PDF／PowerPoint（PPTX）簡報建立案例庫，模擬對話時會自動配對並提供一鍵引用與 AI 參考。')) + '</p>' +
        '</div>' +
        '<div class="cases-hero-actions">' +
          '<span class="chip ' + (synced ? 'emerald' : 'amber') + '">' + escapeHtml(synced ? T('✓ 已連線共享案例檔（data/shared_cases.json）') : T('本機瀏覽器儲存（啟動伺服器可同步共享）')) + '</span>' +
          '<label class="btn btn-sm btn-secondary" style="cursor:pointer;">' +
            escapeHtml(T('📥 匯入 PDF / PPTX / JSON')) +
            '<input type="file" id="case-import-json" accept=".pdf,.pptx,.json,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/json" style="display:none;" />' +
          '</label>' +
          '<button type="button" class="btn btn-sm btn-secondary" id="btn-export-cases">' + escapeHtml(T('📤 匯出共享 JSON')) + '</button>' +
        '</div>' +
      '</div>' +

      '<div class="card cases-form-card">' +
        '<div class="custom-bg-head">' +
          '<div>' +
            '<h2 class="section-title" style="margin:0;">' + escapeHtml(isEditing ? T('編輯共享案例') : T('新增／分享實戰案例')) + '</h2>' +
            '<p class="section-desc" style="margin:3px 0 0;">' + escapeHtml(T('選擇輸入方式：直接打字、現場語音口述、上傳語音錄音檔，或匯入 PDF／PPTX 簡報自動擷取文字。')) + '</p>' +
          '</div>' +
          '<button type="button" class="btn btn-sm btn-secondary" id="btn-case-ai-structure"' + (state.caseStructuring ? ' disabled' : '') + '>' + escapeHtml(state.caseStructuring ? T('⏳ AI 整理中...') : T('✨ AI 一鍵整理案例結構')) + '</button>' +
        '</div>' +

        '<div class="case-input-tabs">' +
          '<button type="button" class="pill-btn' + (mode === 'text' ? ' active' : '') + '" data-case-mode="text">' + escapeHtml(T('✍️ 文字輸入')) + '</button>' +
          '<button type="button" class="pill-btn' + (mode === 'voice' ? ' active' : '') + '" data-case-mode="voice">' + escapeHtml(T('🎤 語音口述錄製')) + '</button>' +
          '<button type="button" class="pill-btn' + (mode === 'audio_file' ? ' active' : '') + '" data-case-mode="audio_file">' + escapeHtml(T('📁 上傳語音檔')) + '</button>' +
          '<button type="button" class="pill-btn' + (mode === 'doc_file' ? ' active' : '') + '" data-case-mode="doc_file">' + escapeHtml(T('📄 匯入 PDF / PPTX')) + '</button>' +
        '</div>' +

        voiceHtml +

        '<div class="custom-bg-grid">' +
          '<div class="form-group">' +
            '<label class="form-label" for="case-title">' + escapeHtml(T('案例標題 *')) + '</label>' +
            '<input type="text" id="case-title" class="input" placeholder="' + escapeHtml(T('例如：用保監局償付率成功打消陳總品牌疑慮')) + '" value="' + escapeHtml(draft.title) + '" />' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label" for="case-author">' + escapeHtml(T('分享人（選填）')) + '</label>' +
            '<input type="text" id="case-author" class="input" placeholder="' + escapeHtml(T('例如：陳顧問／團隊例會')) + '" value="' + escapeHtml(draft.author) + '" />' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label" for="case-module">' + escapeHtml(T('對應產品／異議模組')) + '</label>' +
            '<select id="case-module" class="select">' + modOptions + '</select>' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label" for="case-client-type">' + escapeHtml(T('適用客戶類型（選填）')) + '</label>' +
            '<input type="text" id="case-client-type" class="input" placeholder="' + escapeHtml(T('例如：民企老闆、有甲狀腺結節寶媽')) + '" value="' + escapeHtml(draft.clientType) + '" />' +
          '</div>' +
          '<div class="form-group full-width">' +
            '<label class="form-label" for="case-key-quote">' + escapeHtml(T('最有效的破冰金句／關鍵數據（選填）')) + '</label>' +
            '<input type="text" id="case-key-quote" class="input" placeholder="' + escapeHtml(T('例如：周大福人壽獨立監管，重點看保監局償付能力與實現率')) + '" value="' + escapeHtml(draft.keyQuote) + '" />' +
          '</div>' +
          '<div class="form-group full-width">' +
            '<label class="form-label" for="case-content">' + escapeHtml(T('完整案例經過與參考做法 *')) + '</label>' +
            '<textarea id="case-content" class="textarea" rows="4" placeholder="' + escapeHtml(T('記錄客戶當時遇到什麼疑問、你怎麼拆解或引用了哪些真實數據、最後結果如何...')) + '">' + escapeHtml(draft.content) + '</textarea>' +
          '</div>' +
          '<div class="form-group full-width">' +
            '<label class="form-label" for="case-tags">' + escapeHtml(T('搜尋關鍵字標籤（選填，以逗號分隔）')) + '</label>' +
            '<input type="text" id="case-tags" class="input" placeholder="' + escapeHtml(T('例如：關店新聞, 償付能力, 銀行定存')) + '" value="' + escapeHtml(draft.tags) + '" />' +
          '</div>' +
        '</div>' +

        '<div class="custom-bg-actions" style="margin-top:12px;">' +
          '<span class="custom-bg-hint">' + escapeHtml(T('儲存後會在模擬對話側邊欄自動配對，並在 AI 示範與評分時納入參考')) + '</span>' +
          '<div style="display:flex; gap:8px; flex-wrap:wrap;">' +
            (isEditing ? '<button type="button" class="btn btn-sm btn-secondary" id="btn-cancel-edit-case">' + escapeHtml(T('取消編輯')) + '</button>' : '') +
            '<button type="button" class="btn btn-primary" id="btn-save-case">' + escapeHtml(isEditing ? T('💾 更新共享案例') : T('💾 儲存至共享案例庫')) + '</button>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="cases-filter-bar">' +
        '<select id="case-filter-module" class="select" style="max-width:240px;">' + filterOptions + '</select>' +
        '<input type="text" id="case-search-input" class="input" style="max-width:320px;" placeholder="' + escapeHtml(T('搜尋標題、金句、客戶類型或標籤...')) + '" value="' + escapeHtml(state.caseSearchQuery) + '" />' +
      '</div>' +

      '<div class="cases-list-grid">' + cardsHtml + '</div>';

    // Mode pill bindings
    var modeBtns = root.querySelectorAll('[data-case-mode]');
    for (var mi = 0; mi < modeBtns.length; mi++) {
      modeBtns[mi].addEventListener('click', function () {
        syncCaseDraftFromDOM();
        stopCaseVoiceRecording(true);
        state.caseInputMode = this.getAttribute('data-case-mode');
        state.caseDraft.sourceType = state.caseInputMode;
        renderCasesView();
      });
    }

    var vLangSel = $('case-voice-lang') || $('case-audio-lang');
    if (vLangSel && VoiceEngine) {
      vLangSel.addEventListener('change', function () {
        VoiceEngine.setVoiceLang(this.value);
      });
    }

    var recBtn = $('btn-case-voice-toggle');
    if (recBtn) {
      recBtn.addEventListener('click', startOrStopCaseVoiceRecording);
    }

    var audioFileInput = $('case-audio-file');
    if (audioFileInput && VoiceEngine && VoiceEngine.transcribeAudioFile) {
      audioFileInput.addEventListener('change', function () {
        var file = this.files && this.files[0];
        if (!file) return;
        syncCaseDraftFromDOM();
        state.caseDraft.sourceType = 'audio_file';
        state.caseTranscribing = true;
        renderCasesView();
        var lang = ($('case-audio-lang') && $('case-audio-lang').value) || VoiceEngine.getVoiceLang();
        VoiceEngine.transcribeAudioFile(file, lang)
          .then(function (res) {
            state.caseTranscribing = false;
            var txt = String((res && res.text) || '').trim();
            if (!txt) {
              showToast('未辨識到清楚人聲，請換其他語音檔重試');
            } else {
              var prev = String(state.caseDraft.content || '').trim();
              state.caseDraft.content = prev ? (prev + '\n' + txt) : txt;
              if (!state.caseDraft.title) state.caseDraft.title = txt.replace(/\s+/g, ' ').slice(0, 22);
              showToast(T('✓ 語音檔轉文字完成（') + (res.engine === 'local-whisper' ? T('本地 Whisper') : 'AI') + '）');
            }
            renderCasesView();
          })
          .catch(function (err) {
            state.caseTranscribing = false;
            showToast(T('語音檔轉文字失敗：') + String((err && err.message) || err).slice(0, 56));
            renderCasesView();
          });
      });
    }

    var docFileInput = $('case-doc-file');
    if (docFileInput) {
      docFileInput.addEventListener('change', function () {
        var file = this.files && this.files[0];
        this.value = '';
        if (file) handleCaseDocFileUpload(file);
      });
    }
    var docDropzone = $('case-doc-dropzone');
    if (docDropzone) {
      docDropzone.addEventListener('dragover', function (ev) {
        ev.preventDefault();
        docDropzone.style.borderColor = 'var(--hf-crimson)';
        docDropzone.style.background = '#FAF2EC';
      });
      docDropzone.addEventListener('dragleave', function () {
        docDropzone.style.borderColor = 'rgba(139,29,36,0.28)';
        docDropzone.style.background = '#FDFBF7';
      });
      docDropzone.addEventListener('drop', function (ev) {
        ev.preventDefault();
        docDropzone.style.borderColor = 'rgba(139,29,36,0.28)';
        docDropzone.style.background = '#FDFBF7';
        var file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
        if (file) handleCaseDocFileUpload(file);
      });
    }

    var aiStructBtn = $('btn-case-ai-structure');
    if (aiStructBtn) {
      aiStructBtn.addEventListener('click', function () {
        syncCaseDraftFromDOM();
        var raw = String(state.caseDraft.content || '').trim();
        if (!raw) {
          showToast('請先輸入或錄製案例內容，再點 AI 整理');
          return;
        }
        if (!AIEngine || !AIEngine.isAIActive() || !AIEngine.structureCaseFromTranscript) {
          showToast('請先在右上角填入 AI API Key，或直接手動填寫上方欄位後儲存');
          return;
        }
        state.caseStructuring = true;
        renderCasesView();
        AIEngine.structureCaseFromTranscript(raw, I18n.getLang())
          .then(function (structured) {
            state.caseStructuring = false;
            if (structured.title) state.caseDraft.title = structured.title;
            if (structured.moduleId) state.caseDraft.moduleId = structured.moduleId;
            if (structured.clientType) state.caseDraft.clientType = structured.clientType;
            if (structured.keyQuote) state.caseDraft.keyQuote = structured.keyQuote;
            if (structured.content) state.caseDraft.content = structured.content;
            if (Array.isArray(structured.tags) && structured.tags.length > 0) {
              state.caseDraft.tags = structured.tags.join(', ');
            }
            showToast('✓ AI 已自動整理標題、金句、分類與標籤！');
            renderCasesView();
          })
          .catch(function (err) {
            state.caseStructuring = false;
            showToast(T('AI 整理失敗：') + String((err && err.message) || err).slice(0, 48));
            renderCasesView();
          });
      });
    }

    var saveBtn = $('btn-save-case');
    if (saveBtn) {
      saveBtn.addEventListener('click', function () {
        syncCaseDraftFromDOM();
        if (!String(state.caseDraft.content || '').trim() && !String(state.caseDraft.keyQuote || '').trim()) {
          showToast('請先填寫案例內容或破冰金句');
          return;
        }
        var payload = Object.assign({}, state.caseDraft);
        if (state.editingCaseId) payload.id = state.editingCaseId;
        var isUpdate = Boolean(state.editingCaseId);
        CaseLibrary.saveCase(payload).then(function (res) {
          state.editingCaseId = '';
          state.caseDocStatus = '';
          state.caseDraft = emptyCaseDraft();
          showToast(isUpdate
            ? '已更新共享案例！'
            : (res && res.synced ? '✓ 已儲存並同步至共享案例庫！' : '已儲存至本機案例庫'));
          renderCasesView();
        });
      });
    }

    var cancelEditBtn = $('btn-cancel-edit-case');
    if (cancelEditBtn) {
      cancelEditBtn.addEventListener('click', function () {
        state.editingCaseId = '';
        state.caseDocStatus = '';
        state.caseDraft = emptyCaseDraft();
        renderCasesView();
      });
    }

    var importInput = $('case-import-json');
    if (importInput) {
      importInput.addEventListener('change', function () {
        var file = this.files && this.files[0];
        this.value = '';
        if (!file) return;
        var fName = String(file.name || '').toLowerCase();
        var fType = String(file.type || '').toLowerCase();
        if (/\.ppt$/.test(fName)) {
          showToast('不支援舊版 .ppt 格式，請先於 PowerPoint / Keynote 另存為 .pptx 或 .pdf');
          return;
        }
        if (/\.(pdf|pptx)$/.test(fName) || /pdf|presentationml|powerpoint/.test(fType)) {
          handleCaseDocFileUpload(file);
          return;
        }
        var reader = new FileReader();
        reader.onload = function () {
          try {
            var parsed = JSON.parse(String(reader.result || '[]'));
            var arr = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.cases) ? parsed.cases : null);
            if (!arr) throw new Error('JSON 格式不符');
            CaseLibrary.importCases(arr).then(function (res) {
              showToast(T('✓ 已匯入 ') + (res.count || 0) + T(' 筆共享案例'));
              renderCasesView();
            });
          } catch (e) {
            showToast('匯入失敗：請確認為有效的 PDF、PPTX 或案例 JSON 檔案');
          }
        };
        reader.readAsText(file);
      });
    }

    var exportBtn = $('btn-export-cases');
    if (exportBtn) {
      exportBtn.addEventListener('click', function () {
        var jsonStr = CaseLibrary.exportCasesJson();
        var blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'harbour_shared_cases.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        showToast('已匯出共享案例 JSON 檔案');
      });
    }

    var filterSel = $('case-filter-module');
    if (filterSel) {
      filterSel.addEventListener('change', function () {
        syncCaseDraftFromDOM();
        state.caseFilterModule = this.value;
        renderCasesView();
      });
    }
    var searchEl = $('case-search-input');
    if (searchEl) {
      searchEl.addEventListener('input', function () {
        state.caseSearchQuery = this.value;
        var cursorPos = this.selectionStart;
        renderCasesView();
        var nextEl = $('case-search-input');
        if (nextEl) {
          nextEl.focus();
          try { nextEl.setSelectionRange(cursorPos, cursorPos); } catch (e) { /* ignore */ }
        }
      });
    }

    var toggleBtns = root.querySelectorAll('[data-case-toggle]');
    for (var ti = 0; ti < toggleBtns.length; ti++) {
      toggleBtns[ti].addEventListener('click', function () {
        var id = this.getAttribute('data-case-toggle');
        CaseLibrary.toggleCaseEnabled(id).then(function () { renderCasesView(); });
      });
    }
    var editBtns = root.querySelectorAll('[data-case-edit]');
    for (var ei = 0; ei < editBtns.length; ei++) {
      editBtns[ei].addEventListener('click', function () {
        var id = this.getAttribute('data-case-edit');
        var found = allCases.filter(function (x) { return x.id === id; })[0];
        if (!found) return;
        state.editingCaseId = found.id;
        state.caseInputMode = found.sourceType || 'text';
        state.caseDraft = {
          title: found.title || '',
          author: found.author || '',
          moduleId: found.moduleId || 'all',
          clientType: found.clientType || '',
          sourceType: found.sourceType || 'text',
          keyQuote: found.keyQuote || '',
          content: found.content || '',
          tags: Array.isArray(found.tags) ? found.tags.join(', ') : ''
        };
        renderCasesView();
        window.scrollTo(0, 0);
      });
    }
    var delBtns = root.querySelectorAll('[data-case-del]');
    for (var di = 0; di < delBtns.length; di++) {
      delBtns[di].addEventListener('click', function () {
        var id = this.getAttribute('data-case-del');
        var found = allCases.filter(function (x) { return x.id === id; })[0];
        if (!found) return;
        if (!window.confirm(T('確定要刪除共享案例「') + found.title + T('」嗎？'))) return;
        CaseLibrary.deleteCase(id).then(function () {
          showToast('已刪除該共享案例');
          renderCasesView();
        });
      });
    }
  }

  function renderChatCasesCard(session) {
    var box = $('chat-cases-card');
    if (!box || !CaseLibrary) return;
    var isExamAgent = session && session.config && session.config.mode === 'exam' && session.config.userRole !== 'client';
    if (isExamAgent) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    box.classList.remove('hidden');
    var matched = CaseLibrary.getRelevantCases(session, 4);
    var totalCount = CaseLibrary.getCachedCases().length;

    if (matched.length === 0) {
      box.innerHTML =
        '<div class="cases-ref-head">' +
          '<span class="cases-ref-title">' + escapeHtml(T('📚 相關實戰案例參考')) + '</span>' +
          '<button type="button" class="btn btn-sm btn-secondary" id="btn-chat-open-cases">' + escapeHtml(T('＋ 新增案例')) + '</button>' +
        '</div>' +
        '<div class="persona-sub">' + escapeHtml(totalCount === 0 ? T('目前案例庫尚空；加入語音或文字案例後，對話時會自動配對顯示。') : T('暫無與目前模組相符的啟用案例，可到「案例共享庫」新增。')) + '</div>';
      var addBtn = $('btn-chat-open-cases');
      if (addBtn) addBtn.addEventListener('click', function () { switchView('cases'); });
      return;
    }

    var itemsHtml = matched.map(function (c) {
      return (
        '<details class="cases-ref-item">' +
          '<summary>' + escapeHtml(c.title) + '</summary>' +
          '<div class="cases-ref-body">' +
            (c.keyQuote ? '<div class="case-quote-box" style="font-size:12px;">「' + escapeHtml(c.keyQuote) + '」</div>' : '') +
            (c.content ? '<div>' + escapeHtml(c.content.slice(0, 220)) + (c.content.length > 220 ? '…' : '') + '</div>' : '') +
            '<div style="display:flex; justify-content:flex-end;">' +
              '<button type="button" class="btn btn-sm btn-gold" data-insert-case="' + escapeHtml(c.id) + '">' + escapeHtml(T('📋 引用插入')) + '</button>' +
            '</div>' +
          '</div>' +
        '</details>'
      );
    }).join('');

    box.innerHTML =
      '<div class="cases-ref-head">' +
        '<span class="cases-ref-title">' + escapeHtml(T('📚 相關實戰案例參考（') + matched.length + '）') + '</span>' +
        '<button type="button" class="btn btn-sm btn-secondary" id="btn-chat-open-cases">' + escapeHtml(T('管理')) + '</button>' +
      '</div>' +
      itemsHtml;

    var openBtn = $('btn-chat-open-cases');
    if (openBtn) openBtn.addEventListener('click', function () { switchView('cases'); });

    var insBtns = box.querySelectorAll('[data-insert-case]');
    for (var i = 0; i < insBtns.length; i++) {
      insBtns[i].addEventListener('click', function () {
        var id = this.getAttribute('data-insert-case');
        var found = matched.filter(function (x) { return x.id === id; })[0];
        if (!found) return;
        var snippet = found.keyQuote
          ? (T('我分享一個之前真實遇過的案例：') + found.keyQuote)
          : (T('我分享一個之前真實遇過的案例：') + String(found.content || '').replace(/\s+/g, ' ').slice(0, 120));
        var input = $('chat-input');
        var inLive = state.session && state.session.conversationMode === 'live';
        if (!inLive && input && !input.disabled) {
          input.value = input.value.trim() ? (input.value.trim() + ' ' + snippet) : snippet;
          input.focus();
          showToast('已插入案例引用到輸入框！');
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(snippet).then(function () {
            showToast('已複製案例引用話術，可直接口頭參考！');
          }).catch(function () {
            showToast(snippet);
          });
        } else {
          showToast(snippet);
        }
      });
    }
  }

  // ==================== View 5: History ====================
  function buildTrendSvg(list) {
    var recent = list.slice(0, 12).reverse();
    if (recent.length < 2) return '';
    var w = 680;
    var h = 150;
    var padX = 36;
    var padY = 20;
    var innerW = w - padX * 2;
    var innerH = h - padY * 2;

    var coords = recent.map(function (r, idx) {
      var x = padX + (innerW * idx) / (recent.length - 1);
      var y = padY + innerH * (1 - r.totalScore / 100);
      return { x: x, y: y, score: r.totalScore };
    });

    var poly = coords.map(function (c) { return c.x.toFixed(1) + ',' + c.y.toFixed(1); }).join(' ');
    var dots = coords.map(function (c) {
      return '<circle cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="4.5" fill="#8B1D24" stroke="#FFFFFF" stroke-width="1.5"/>' +
        '<text x="' + c.x.toFixed(1) + '" y="' + (c.y - 9).toFixed(1) + '" text-anchor="middle" font-size="11" font-weight="700" fill="#681319">' + c.score + '</text>';
    }).join('');

    return (
      '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%; max-height:170px;">' +
        '<line x1="' + padX + '" y1="' + (padY + innerH * 0.2) + '" x2="' + (w - padX) + '" y2="' + (padY + innerH * 0.2) + '" stroke="#ECE4D7" stroke-dasharray="4 4"/>' +
        '<line x1="' + padX + '" y1="' + (padY + innerH * 0.4) + '" x2="' + (w - padX) + '" y2="' + (padY + innerH * 0.4) + '" stroke="#ECE4D7" stroke-dasharray="4 4"/>' +
        '<line x1="' + padX + '" y1="' + padY + '" x2="' + (w - padX) + '" y2="' + padY + '" stroke="#ECE4D7"/>' +
        '<line x1="' + padX + '" y1="' + (padY + innerH) + '" x2="' + (w - padX) + '" y2="' + (padY + innerH) + '" stroke="#D4C5B0"/>' +
        '<polyline points="' + poly + '" fill="none" stroke="#C59B4E" stroke-width="2.5" stroke-linejoin="round"/>' +
        dots +
      '</svg>'
    );
  }

  function renderHistoryView() {
    var list = loadHistory();
    if (list.length === 0) {
      $('view-history').innerHTML =
        '<div class="card empty-state">' +
          '<h3 style="margin:0 0 8px; color:var(--hf-crimson-dark);">' + escapeHtml(T('目前還沒有練習紀錄')) + '</h3>' +
          '<p style="margin:0 0 18px;">' + escapeHtml(T('完成一次模擬對話後，系統會自動把分數、五維雷達與改善建議保存在你的瀏覽器本機。')) + '</p>' +
          '<button type="button" class="btn btn-primary" id="btn-hist-start">' + escapeHtml(T('立即開始第一次練習')) + '</button>' +
        '</div>';
      $('btn-hist-start').addEventListener('click', function () { switchView('setup'); });
      return;
    }

    var total = list.length;
    var sum = 0;
    var max = 0;
    var modCount = {};
    list.forEach(function (r) {
      sum += r.totalScore || 0;
      if ((r.totalScore || 0) > max) max = r.totalScore;
      var m = (r.configSummary && r.configSummary.primaryModuleName) || '其他';
      modCount[m] = (modCount[m] || 0) + 1;
    });
    var avg = Math.round(sum / total);
    var topMod = Object.keys(modCount).sort(function (a, b) { return modCount[b] - modCount[a]; })[0] || '-';
    var trendSvg = buildTrendSvg(list);

    var itemsHtml = list.map(function (r) {
      var cfg = r.configSummary || {};
      var dt = new Date(r.createdAt);
      var dateStr = isNaN(dt.getTime()) ? '' : (dt.getFullYear() + '/' + (dt.getMonth() + 1) + '/' + dt.getDate() + ' ' + String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0'));
      return (
        '<div class="history-item">' +
          '<div style="display:flex; align-items:center; gap:14px;">' +
            '<div class="history-score-badge"><span>' + r.totalScore + '</span><small>' + escapeHtml(r.grade) + '</small></div>' +
            '<div>' +
              '<div style="font-weight:700;">' + escapeHtml(T(cfg.primaryModuleName || '模擬對話')) + (cfg.secondaryModuleName ? ' ＋ ' + escapeHtml(T(cfg.secondaryModuleName)) : '') + '</div>' +
              '<div class="persona-sub">' + escapeHtml(T(cfg.clientName || '')) + '（' + escapeHtml(T(cfg.attitudeLabel || '')) + '）· ' + escapeHtml(dateStr) + ' · ' + escapeHtml(r.engineUsed === 'ai' ? 'AI' : T('離線')) + '</div>' +
            '</div>' +
          '</div>' +
          '<div style="display:flex; gap:8px;">' +
            '<button type="button" class="btn btn-sm btn-secondary" data-open-report="' + escapeHtml(r.sessionId) + '">' + escapeHtml(T('查看報告')) + '</button>' +
            '<button type="button" class="btn btn-sm btn-danger-outline" data-del-report="' + escapeHtml(r.sessionId) + '">' + escapeHtml(T('刪除')) + '</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    $('view-history').innerHTML =
      '<div class="kpi-grid">' +
        '<div class="kpi-card"><div class="kpi-label">' + escapeHtml(T('總練習次數')) + '</div><div class="kpi-value">' + total + '</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">' + escapeHtml(T('平均得分')) + '</div><div class="kpi-value">' + avg + '</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">' + escapeHtml(T('最高得分')) + '</div><div class="kpi-value">' + max + '</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">' + escapeHtml(T('最常練習模組')) + '</div><div class="kpi-value" style="font-size:17px; padding-top:8px;">' + escapeHtml(T(topMod)) + '</div></div>' +
      '</div>' +
      (trendSvg ? '<div class="card trend-chart-card"><h3 class="section-title" style="font-size:16px; margin-bottom:10px;">' + escapeHtml(T('近期成績進步曲線')) + '</h3>' + trendSvg + '</div>' : '') +
      '<div class="section-header">' +
        '<h2 class="section-title">' + escapeHtml(T('歷次評分報告')) + '</h2>' +
        '<button type="button" class="btn btn-sm btn-danger-outline" id="btn-clear-history">' + escapeHtml(T('清空全部紀錄')) + '</button>' +
      '</div>' +
      '<div class="history-list">' + itemsHtml + '</div>';

    var openBtns = $('view-history').querySelectorAll('[data-open-report]');
    for (var i = 0; i < openBtns.length; i++) {
      openBtns[i].addEventListener('click', function () {
        var id = this.getAttribute('data-open-report');
        var found = list.filter(function (x) { return x.sessionId === id; })[0];
        if (found) {
          state.currentReport = found;
          switchView('report');
        }
      });
    }

    var delBtns = $('view-history').querySelectorAll('[data-del-report]');
    for (var j = 0; j < delBtns.length; j++) {
      delBtns[j].addEventListener('click', function () {
        deleteHistoryItem(this.getAttribute('data-del-report'));
        showToast('已刪除該筆紀錄');
      });
    }

    $('btn-clear-history').addEventListener('click', function () {
      if (window.confirm(T('確定要清空所有本機歷史練習紀錄嗎？'))) {
        localStorage.removeItem(HISTORY_KEY);
        renderHistoryView();
      }
    });
  }

  // ==================== AI Settings Modal ====================
  function openAIModal() {
    var settings = AIEngine.getSettings();
    var radios = document.querySelectorAll('input[name="ai-provider"]');
    for (var i = 0; i < radios.length; i++) {
      radios[i].checked = radios[i].value === settings.provider;
    }
    $('ai-api-key').value = settings.apiKey || '';
    $('ai-model').value = settings.model || 'gemini-flash-latest';
    $('ai-base-url').value = settings.baseUrl || 'https://api.openai.com/v1';
    if ($('ai-qwen-region')) $('ai-qwen-region').value = (settings.qwenRegion === 'cn' || settings.qwenRegion === 'hk') ? settings.qwenRegion : 'intl';
    if ($('ai-qwen-live-model')) $('ai-qwen-live-model').value = settings.qwenLiveModel || 'qwen-audio-4-live';
    if ($('ai-qwen-workspace')) $('ai-qwen-workspace').value = settings.qwenWorkspaceId || '';
    if ($('ai-qwen-voice')) {
      var qVoice = settings.qwenVoice || 'auto';
      if (qVoice === 'Ethan') qVoice = 'wulong';
      if (qVoice === 'Cherry') qVoice = 'xiaoman';
      $('ai-qwen-voice').value = qVoice;
    }
    if ($('ai-qwen-proxy')) $('ai-qwen-proxy').value = settings.qwenWsProxyUrl || '';
    $('ai-test-result').classList.add('hidden');
    syncAIModalFields();
    $('ai-modal').classList.remove('hidden');
  }

  function closeAIModal() {
    $('ai-modal').classList.add('hidden');
  }

  function getSelectedProviderInModal() {
    var checked = document.querySelector('input[name="ai-provider"]:checked');
    return checked ? checked.value : 'offline';
  }

  function syncAIModalFields() {
    var provider = getSelectedProviderInModal();
    var cards = document.querySelectorAll('#ai-provider-list .radio-card');
    for (var i = 0; i < cards.length; i++) {
      cards[i].classList.toggle('active', cards[i].getAttribute('data-provider') === provider);
    }
    var fieldsWrap = $('ai-fields-wrap');
    fieldsWrap.classList.toggle('hidden', provider === 'offline');
    $('ai-baseurl-group').classList.toggle('hidden', provider !== 'openai');
    if ($('ai-qwen-group')) $('ai-qwen-group').classList.toggle('hidden', provider !== 'qwen');
    var modelLbl = $('ai-model-label');
    if (modelLbl) {
      modelLbl.textContent = provider === 'qwen' ? T('對話／評分文字模型（建議 qwen-plus）') : T('模型名稱');
    }
    var curModel = String($('ai-model').value || '').trim();
    if (provider === 'gemini' && (!curModel || /^(qwen|gpt|o1|o3|claude)/i.test(curModel))) {
      $('ai-model').value = 'gemini-2.5-flash';
    }
    if (provider === 'qwen' && (!curModel || /^(gemini|gpt|o1|o3|claude)/i.test(curModel) || /audio-4-live|realtime/i.test(curModel))) {
      $('ai-model').value = 'qwen-plus';
    }
    if (provider === 'openai' && (!curModel || /^(gemini|qwen)/i.test(curModel))) {
      $('ai-model').value = 'gpt-4o-mini';
    }
  }

  // ==================== Hands-Free & Live Phone Call ====================
  function clearHandsFreeTimer() {
    if (state.handsFreeTimer) {
      clearTimeout(state.handsFreeTimer);
      state.handsFreeTimer = null;
    }
  }

  function renderLiveCallBar() {
    var bar = $('live-call-bar');
    if (!bar) return;
    var isLockedLive = Boolean(state.session && state.session.conversationMode === 'live');
    if (!state.liveSession && !isLockedLive) {
      bar.className = 'live-call-bar hidden';
      bar.removeAttribute('data-bar-disc');
      bar.innerHTML = '';
      return;
    }
    var isUserClientLive = state.session && state.session.config && state.session.config.userRole === 'client';
    var clientDispName = state.session && state.session.config ? T(state.session.config.clientName || '客戶') : T('客戶');
    var liveRoleText = isUserClientLive
      ? (T('你：客戶（') + clientDispName + T('） ｜ AI：港灣業務員'))
      : (T('你：業務員 ｜ AI：客戶（') + clientDispName + T('）'));
    var isDisc = !state.liveSession || state.liveStatus === 'disconnected' || state.liveDisconnected;
    var isScoring = Boolean(state.isBusy);
    var stCls = (isDisc || isScoring) ? 'connecting' : state.liveStatus === 'connecting' ? 'connecting' : state.liveStatus === 'speaking' ? 'speaking' : '';
    var title = isScoring
      ? T('⏳ 正在依據 54 頁手冊生成深度評分報告，請稍候...')
      : isDisc
        ? T('即時通話連線已中斷（本輪仍鎖定真人通話模式，不會變成機器朗讀）')
        : state.liveStatus === 'connecting'
          ? T('正在接通零延遲真人語音通話...')
          : state.liveStatus === 'speaking'
            ? (isUserClientLive ? T('港灣業務員說話中（隨時開口即可打斷）') : T('客戶說話中（隨時開口即可打斷）'))
            : state.liveMuted
              ? T('已靜音・通話保持中')
              : T('通話中・直接開口講話（可隨時打斷）');
    var activeVoice = (state.liveSession && state.liveSession.getVoice) ? state.liveSession.getVoice() : '';
    var subParts = [];
    if (state.liveModel) subParts.push(state.liveModel.replace(/^models\//, ''));
    if (activeVoice) subParts.push(T('音色：') + activeVoice);
    subParts.push('v' + APP_VERSION);
    var sub = subParts.join(' · ');
    var scoreBtnLabel = isScoring ? T('⏳ 評分生成中...') : T('📞 結束本輪並評分');
    bar.className = 'live-call-bar' + (stCls ? ' ' + stCls : '');

    // Update in place when structure matches so active clicks are never dropped
    if (bar.querySelector('.live-call-main') && bar.getAttribute('data-bar-disc') === String(isDisc)) {
      var statusEl = bar.querySelector('.live-call-status-text');
      if (statusEl) statusEl.textContent = title;
      var roleEl = bar.querySelector('.live-call-role-pill');
      if (roleEl) roleEl.textContent = liveRoleText;
      var subEl = bar.querySelector('.live-call-sub');
      if (subEl) {
        subEl.textContent = sub;
        subEl.classList.toggle('hidden', !sub);
      }
      var muteBtnInPlace = $('btn-live-mute');
      if (muteBtnInPlace) {
        muteBtnInPlace.className = 'live-action-btn' + (state.liveMuted ? ' muted' : '');
        muteBtnInPlace.textContent = state.liveMuted ? T('取消靜音') : T('靜音');
        muteBtnInPlace.disabled = isScoring;
      }
      var reconnInPlace = $('btn-live-reconnect');
      if (reconnInPlace) reconnInPlace.disabled = isScoring;
      var scoreInPlace = $('btn-live-hangup-score');
      if (scoreInPlace) {
        scoreInPlace.disabled = isScoring;
        scoreInPlace.textContent = scoreBtnLabel;
      }
      return;
    }

    var bars = '';
    for (var i = 0; i < 6; i++) {
      bars += '<span class="voice-meter-bar" data-bar="' + i + '"></span>';
    }
    bar.setAttribute('data-bar-disc', String(isDisc));
    bar.innerHTML =
      '<div class="live-call-main">' +
        '<span class="live-call-dot"></span>' +
        '<div>' +
          '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">' +
            '<div class="live-call-status-text">' + escapeHtml(title) + '</div>' +
            '<span class="live-call-role-pill">' + escapeHtml(liveRoleText) + '</span>' +
          '</div>' +
          '<div class="live-call-sub' + (sub ? '' : ' hidden') + '">' + escapeHtml(sub) + '</div>' +
        '</div>' +
        '<span class="live-call-timer" id="live-call-timer">' + formatSeconds(state.liveSeconds) + '</span>' +
        '<span class="live-call-meter" id="live-call-meter">' + bars + '</span>' +
      '</div>' +
      '<div class="live-call-actions">' +
        (!isDisc ? '<button type="button" class="live-action-btn' + (state.liveMuted ? ' muted' : '') + '" id="btn-live-mute"' + (isScoring ? ' disabled' : '') + '>' + escapeHtml(state.liveMuted ? T('取消靜音') : T('靜音')) + '</button>' : '') +
        '<button type="button" class="live-action-btn" id="btn-live-reconnect"' + (isScoring ? ' disabled' : '') + '>' + escapeHtml(T('🔄 重新連線')) + '</button>' +
        '<button type="button" class="live-action-btn hangup" id="btn-live-hangup-score"' + (isScoring ? ' disabled' : '') + '>' + escapeHtml(scoreBtnLabel) + '</button>' +
      '</div>';
  }

  function updateLiveCallMeter(level) {
    var meter = $('live-call-meter');
    if (!meter) return;
    var bars = meter.querySelectorAll('.voice-meter-bar');
    var factors = [0.65, 1.0, 0.85, 1.1, 0.75, 0.55];
    for (var i = 0; i < bars.length; i++) {
      var h = Math.max(4, Math.min(18, Math.round(4 + (level / 100) * 14 * factors[i])));
      bars[i].style.height = h + 'px';
    }
  }

  function stopLiveCall(goToScore, stayDisconnectedInLive) {
    if (state.liveTimerId) {
      clearInterval(state.liveTimerId);
      state.liveTimerId = null;
    }
    var ls = state.liveSession;
    state.liveSession = null;
    state.liveStatus = stayDisconnectedInLive ? 'disconnected' : 'idle';
    state.liveDisconnected = Boolean(stayDisconnectedInLive);
    state.liveMuted = false;
    state.liveSeconds = 0;
    state.liveModel = '';
    if (state.avatarCtrl) state.avatarCtrl.setUserSpeaking(0);
    if (state.session) {
      if (state.liveUserStreamIdx >= 0 && state.session.messages[state.liveUserStreamIdx]) {
        state.session.messages[state.liveUserStreamIdx].streaming = false;
      }
      if (state.liveClientStreamIdx >= 0 && state.session.messages[state.liveClientStreamIdx]) {
        state.session.messages[state.liveClientStreamIdx].streaming = false;
      }
    }
    state.liveUserStreamIdx = -1;
    state.liveClientStreamIdx = -1;
    if (ls) {
      try { ls.stop(); } catch (e) { /* ignore */ }
    }
    if (goToScore) {
      finishAndScoreSession();
    } else if (state.view === 'chat') {
      renderChatView();
    }
  }

  function toggleSessionRole() {
    if (!state.session) return;
    if (state.session.started) {
      showToast('本輪對話進行中，角色與模式已鎖定；請先結束本輪對話後再切換');
      return;
    }
    var nextRole = state.session.config.userRole === 'client' ? 'agent' : 'client';
    state.session.config.userRole = nextRole;
    state.config.userRole = nextRole;
    renderChatView();
    showToast(nextRole === 'client'
      ? '已切換角色：你是客戶，AI 扮演港灣資深業務員'
      : '已切換角色：你是業務員，AI 扮演客戶');
  }

  function startLiveCall() {
    if (!state.session) return;
    if (state.session.started && state.session.conversationMode === 'turn') {
      showToast('本輪已鎖定「輪流語音／文字模式」，請先結束本輪對話後再切換模式');
      return;
    }
    if (state.liveSession) {
      showToast('目前已在真人即時通話模式中；請點擊「結束本輪並評分」結束本輪');
      return;
    }
    if (!LiveEngine || !LiveEngine.isSupported || !LiveEngine.isSupported()) {
      showToast('請先在右上角填入 Gemini 或阿里雲 Qwen API Key 以啟用零延遲真人通話（或選擇「輪流語音／文字對話」）');
      openAIModal();
      return;
    }

    clearHandsFreeTimer();
    stopActiveVoice(true);
    if (VoiceEngine && VoiceEngine.stopSpeaking) VoiceEngine.stopSpeaking();

    var session = state.session;
    session.started = true;
    session.conversationMode = 'live';
    session.engineMode = 'ai';
    state.liveDisconnected = false;
    var ls = LiveEngine.createLiveSession();
    state.liveSession = ls;
    state.liveStatus = 'connecting';
    state.liveMuted = false;
    state.liveSeconds = 0;
    state.liveModel = '';
    state.liveUserStreamIdx = -1;
    state.liveClientStreamIdx = -1;
    renderChatView();

    state.liveTimerId = setInterval(function () {
      if (!state.liveSession) return;
      state.liveSeconds += 1;
      var tEl = $('live-call-timer');
      if (tEl) tEl.textContent = formatSeconds(state.liveSeconds);
    }, 1000);

    var liveAv = getSessionAvatar();
    ls.start({
      session: session,
      uiLang: I18n.getLang(),
      gender: liveAv ? liveAv.gender : '',
      voicePref: VoiceEngine
        ? (VoiceEngine.matchVoiceToGender
          ? VoiceEngine.matchVoiceToGender(VoiceEngine.getClientVoice(), liveAv ? liveAv.gender : '')
          : VoiceEngine.getClientVoice())
        : 'auto',
      onStateChange: function (st, modelName) {
        if (!state.liveSession) return;
        if (modelName) state.liveModel = modelName;
        if (st === 'connecting' || st === 'listening' || st === 'speaking' || st === 'disconnected') {
          state.liveStatus = st;
          if (st !== 'disconnected') state.liveDisconnected = false;
          renderLiveCallBar();
          syncAvatarStage();
        }
      },
      onOutputLevel: function (level, spread) {
        if (state.avatarCtrl) {
          state.avatarCtrl.setAudioLevel(level, true, spread);
        }
      },
      onLevel: function (level) {
        updateLiveCallMeter(level);
        if (state.avatarCtrl) state.avatarCtrl.setUserSpeaking(level / 100);
      },
      onUserTranscript: function (text, isFinal) {
        if (!state.session) return;
        var clean = String(text || '').trim();
        if (!clean) return;
        if (state.liveUserStreamIdx < 0 || !state.session.messages[state.liveUserStreamIdx]) {
          state.session.messages.push({
            role: 'user',
            content: clean,
            streaming: !isFinal,
            timestamp: new Date().toISOString(),
            evalSummary: null
          });
          state.liveUserStreamIdx = state.session.messages.length - 1;
        } else {
          var uMsg = state.session.messages[state.liveUserStreamIdx];
          uMsg.content = clean;
          uMsg.streaming = !isFinal;
        }
        if (isFinal) {
          var doneMsg = state.session.messages[state.liveUserStreamIdx];
          var globalFlags = OfflineEngine.checkGlobalRedFlags ? OfflineEngine.checkGlobalRedFlags(clean) : [];
          if (globalFlags.length > 0) {
            doneMsg.evalSummary = { redFlag: globalFlags[0].label };
            state.session.trust = Math.max(5, state.session.trust - 12);
          }
          var curSc = OfflineEngine.getCurrentScenario(state.session);
          if (curSc) {
            var backupEval = OfflineEngine.evaluateTurn(curSc, clean, state.session.config, false);
            backupEval.turnNumber = state.session.evaluations.length + 1;
            backupEval.clientPrompt = state.liveUserStreamIdx > 0 ? state.session.messages[state.liveUserStreamIdx - 1].content : '';
            state.session.evaluations.push(backupEval);
          }
          state.session.currentTurnIndex += 1;
          state.liveUserStreamIdx = -1;
          var userCount = state.session.messages.filter(function (m) { return m.role === 'user'; }).length;
          var tb = $('chat-turn-badge');
          if (tb) tb.textContent = T('第 ') + Math.max(1, userCount + 1) + T(' 輪對話');
        }
        renderChatMessagesOnly();
      },
      onClientTranscript: function (text, isFinal) {
        if (!state.session) return;
        var clean = String(text || '').trim();
        if (!clean) return;
        if (state.liveClientStreamIdx < 0 || !state.session.messages[state.liveClientStreamIdx]) {
          state.session.messages.push({
            role: 'client',
            content: clean,
            streaming: !isFinal,
            timestamp: new Date().toISOString()
          });
          state.liveClientStreamIdx = state.session.messages.length - 1;
        } else {
          var cMsg = state.session.messages[state.liveClientStreamIdx];
          cMsg.content = clean;
          cMsg.streaming = !isFinal;
        }
        if (isFinal) {
          state.liveClientStreamIdx = -1;
        }
        renderChatMessagesOnly();
      },
      onTurnComplete: function () {
        if (state.session) {
          if (state.liveUserStreamIdx >= 0 && state.session.messages[state.liveUserStreamIdx]) {
            state.session.messages[state.liveUserStreamIdx].streaming = false;
            state.liveUserStreamIdx = -1;
          }
          if (state.liveClientStreamIdx >= 0 && state.session.messages[state.liveClientStreamIdx]) {
            state.session.messages[state.liveClientStreamIdx].streaming = false;
            state.liveClientStreamIdx = -1;
          }
          renderChatMessagesOnly();
        }
      },
      onError: function (msg) {
        if (msg === 'no-live-key' || msg === 'no-gemini-key') {
          showToast('請先在右上角填入 Gemini 或阿里雲 Qwen API Key 以啟用零延遲真人通話');
          openAIModal();
        } else {
          showToast(String(msg || '即時通話連線異常'));
        }
      },
      onClose: function () {
        if (state.liveSession === ls) {
          // Stay locked inside Live mode UI with reconnect option — never drop silently into robotic TTS!
          stopLiveCall(false, true);
        }
      }
    });
  }

  // ==================== Voice Input (Dual Strategy + Volume Meter) ====================
  function renderVoiceStatusBar() {
    var bar = $('voice-status-bar');
    if (!bar) return;

    if (state.voiceStatus === 'idle') {
      bar.className = 'voice-status-bar hidden';
      bar.innerHTML = '';
      return;
    }

    if (state.voiceStatus === 'starting') {
      bar.className = 'voice-status-bar transcribing';
      bar.innerHTML = '<div class="voice-status-main"><span>' + escapeHtml(T('正在開啟麥克風與語音辨識，請允許權限...')) + '</span></div>' +
        '<button type="button" class="btn btn-sm btn-secondary" id="btn-voice-stop">' + escapeHtml(T('取消')) + '</button>';
      var cBtn = $('btn-voice-stop');
      if (cBtn) cBtn.addEventListener('click', function () { stopActiveVoice(true); });
      return;
    }

    if (state.voiceStatus === 'transcribing') {
      var tLabel = state.voiceMode === 'local-whisper'
        ? T('正在用本地 Whisper 離線辨識剛才的語音...')
        : T('正在透過 AI 將錄音轉成文字...');
      bar.className = 'voice-status-bar transcribing';
      bar.innerHTML = '<div class="voice-status-main"><span>' + escapeHtml(tLabel) + '</span></div>';
      return;
    }

    if (state.voiceStatus === 'recording') {
      var modeLabel = state.voiceMode === 'local-whisper'
        ? T('本地離線錄音中・說完點停止')
        : state.voiceMode === 'recorder'
          ? T('AI 錄音中・說完點停止')
          : T('聆聽中・即時辨識');
      var bars = '';
      for (var i = 0; i < 6; i++) {
        bars += '<span class="voice-meter-bar" data-bar="' + i + '"></span>';
      }
      var interimHtml = state.voiceInterim
        ? '<span class="voice-interim-text">' + escapeHtml(state.voiceInterim) + '</span>'
        : '';
      bar.className = 'voice-status-bar recording';
      bar.innerHTML =
        '<div class="voice-status-main">' +
          '<span class="voice-dot"></span>' +
          '<strong>' + escapeHtml(modeLabel) + '</strong>' +
          '<span class="voice-timer" id="voice-timer">' + formatSeconds(state.voiceSeconds) + '</span>' +
          '<span class="voice-meter" id="voice-meter">' + bars + '</span>' +
          interimHtml +
        '</div>' +
        '<div style="display:flex; gap:6px;">' +
          '<button type="button" class="btn btn-sm btn-secondary" id="btn-voice-cancel">' + escapeHtml(T('取消')) + '</button>' +
          '<button type="button" class="btn btn-sm btn-primary" id="btn-voice-stop">' + escapeHtml(T('停止並轉文字')) + '</button>' +
        '</div>';
      var cBtn2 = $('btn-voice-cancel');
      if (cBtn2) cBtn2.addEventListener('click', function () {
        state.handsFreeSuppressed = true;
        clearHandsFreeTimer();
        stopActiveVoice(true);
      });
      var sBtn = $('btn-voice-stop');
      if (sBtn) sBtn.addEventListener('click', function () { stopActiveVoice(false); });
      return;
    }

    if (state.voiceStatus === 'error' && state.voiceError) {
      bar.className = 'voice-status-bar error';
      bar.innerHTML =
        '<div style="flex:1; min-width:200px;">' +
          '<div class="voice-error-title">⚠ ' + escapeHtml(T(state.voiceError.title)) + '</div>' +
          '<div class="voice-error-detail">' + escapeHtml(T(state.voiceError.detail)) + '</div>' +
        '</div>' +
        '<button type="button" class="voice-dismiss-btn" id="btn-voice-dismiss" aria-label="Dismiss">×</button>';
      var dBtn = $('btn-voice-dismiss');
      if (dBtn) {
        dBtn.addEventListener('click', function () {
          state.voiceStatus = 'idle';
          state.voiceError = null;
          renderVoiceStatusBar();
        });
      }
    }
  }

  function updateVoiceMeter(level) {
    var meter = $('voice-meter');
    if (!meter) return;
    var bars = meter.querySelectorAll('.voice-meter-bar');
    var factors = [0.65, 1.0, 0.85, 1.1, 0.75, 0.55];
    for (var i = 0; i < bars.length; i++) {
      var h = Math.max(4, Math.min(18, Math.round(4 + (level / 100) * 14 * factors[i])));
      bars[i].style.height = h + 'px';
    }
  }

  function stopActiveVoice(cancelOnly) {
    if (state.voiceSession) {
      var vs = state.voiceSession;
      var mode = vs.getMode ? vs.getMode() : '';
      if ((mode === 'local-whisper' || mode === 'recorder') && !cancelOnly) {
        vs.stop(false);
        return;
      }
      state.voiceSession = null;
      vs.stop(Boolean(cancelOnly));
    }
    state.isRecording = false;
    state.voiceInterim = '';
    state.voiceSeconds = 0;
    if (cancelOnly || state.voiceStatus === 'recording' || state.voiceStatus === 'starting') {
      state.voiceStatus = 'idle';
      state.voiceError = null;
    }
    var vb = $('btn-voice-input');
    if (vb) {
      vb.classList.remove('recording');
      vb.title = T('語音輸入');
    }
    renderVoiceStatusBar();
  }

  function toggleVoiceInput() {
    if (!VoiceEngine) return;
    if (!state.session || !state.session.started) {
      showToast('請先點擊「開始模擬對話」正式開始');
      return;
    }
    if (state.liveSession) {
      showToast('正在進行真人即時通話，直接開口講話即可');
      return;
    }
    if (state.isRecording || state.voiceStatus === 'starting') {
      stopActiveVoice(false);
      return;
    }

    clearHandsFreeTimer();
    state.handsFreeSuppressed = false;
    var input = $('chat-input');
    var existingText = input ? input.value : '';
    var vs = VoiceEngine.createSession();
    state.voiceSession = vs;
    state.voiceStatus = 'starting';
    state.voiceError = null;
    state.voiceInterim = '';
    state.voiceSeconds = 0;
    renderVoiceStatusBar();

    vs.start({
      baseText: existingText,
      autoVad: Boolean(VoiceEngine.getHandsFreeMode && VoiceEngine.getHandsFreeMode()),
      onVadState: function (vadSt) {
        if (vadSt === 'silence-stop') {
          showToast('偵測到說完停頓，自動辨識中...');
        }
      },
      onStart: function (mode) {
        state.isRecording = true;
        state.voiceStatus = 'recording';
        state.voiceMode = mode;
        var vb = $('btn-voice-input');
        if (vb) {
          vb.classList.add('recording');
          vb.title = T('點擊停止錄音');
        }
        renderVoiceStatusBar();
      },
      onTick: function (sec) {
        state.voiceSeconds = sec;
        var tEl = $('voice-timer');
        if (tEl) tEl.textContent = formatSeconds(sec);
      },
      onLevel: function (level) {
        updateVoiceMeter(level);
        if (state.avatarCtrl) state.avatarCtrl.setUserSpeaking(level / 100);
      },
      onInterim: function (interim) {
        state.voiceInterim = interim;
        var el = $('voice-status-bar') ? $('voice-status-bar').querySelector('.voice-interim-text') : null;
        if (el) el.textContent = interim;
        else if (interim && state.voiceStatus === 'recording') renderVoiceStatusBar();
      },
      onAudioReady: function (audioBlob, durationSec) {
        var session = state.session;
        var isLongAudio = Boolean((audioBlob && audioBlob.size > 350 * 1024) || (Number(durationSec) >= 40));
        var canOneShot = Boolean(
          !isLongAudio &&
          session &&
          !session.isComplete &&
          session.engineMode === 'ai' &&
          AIEngine.isAIActive() &&
          AIEngine.getSettings().provider === 'gemini' &&
          AIEngine.sendVoiceTurn &&
          VoiceEngine.getAutoSendVoice() &&
          !existingText.trim()
        );
        if (!canOneShot) return false;

        // Fast one-shot path: skip local Whisper /api/stt and get BOTH transcript + client reply in ONE Gemini call!
        state.voiceSession = null;
        state.isRecording = false;
        state.voiceInterim = '';
        state.voiceSeconds = 0;
        state.voiceStatus = 'idle';
        var vb0 = $('btn-voice-input');
        if (vb0) {
          vb0.classList.remove('recording');
          vb0.title = T('語音輸入');
        }
        renderVoiceStatusBar();

        var pendingUserMsg = {
          role: 'user',
          content: T('🎙 正在聽寫並思考回覆...'),
          timestamp: new Date().toISOString(),
          evalSummary: null
        };
        session.messages.push(pendingUserMsg);
        state.isBusy = true;
        renderChatView();

        var curScenario = OfflineEngine.getCurrentScenario(session);
        AIEngine.sendVoiceTurn(session, audioBlob, VoiceEngine.getVoiceLang(), I18n.getLang())
          .then(function (res) {
            var transcript = String(res.userTranscript || '').trim() || T('（語音內容較短）');
            pendingUserMsg.content = transcript;
            var globalFlags = OfflineEngine.checkGlobalRedFlags ? OfflineEngine.checkGlobalRedFlags(transcript) : [];
            pendingUserMsg.evalSummary = globalFlags.length > 0
              ? { redFlag: globalFlags[0].label }
              : { isAiReaction: true, mood: res.mood, delta: res.trustDelta };

            var backupEval = curScenario ? OfflineEngine.evaluateTurn(curScenario, transcript, session.config, state.hintRevealedForTurn === session.currentTurnIndex) : null;
            if (backupEval) {
              backupEval.turnNumber = session.evaluations.length + 1;
              backupEval.clientPrompt = session.messages.length >= 2 ? session.messages[session.messages.length - 2].content : '';
              session.evaluations.push(backupEval);
            }

            session.trust = Math.max(5, Math.min(100, session.trust + res.trustDelta));
            session.currentMood = res.mood || session.currentMood;
            session.currentFeeling = res.feeling || session.currentFeeling;
            session.shouldEnd = Boolean(res.shouldEnd);
            session.messages.push({
              role: 'client',
              content: res.reply,
              stage: res.stage,
              mood: res.mood,
              feeling: res.feeling,
              timestamp: new Date().toISOString()
            });
            var newAiIdx = session.messages.length - 1;
            session.currentTurnIndex += 1;
            state.isBusy = false;
            renderChatView();
            if (VoiceEngine && VoiceEngine.getAutoSpeak()) speakClientMessage(newAiIdx);
          })
          .catch(function (err) {
            // Graceful fallback: transcribe via local Whisper /api/stt, then send normally!
            session.messages.pop();
            state.isBusy = false;
            renderChatView();
            showToast('一步語音暫不可用，改用本地 Whisper 辨識...');
            fetch('/api/stt?lang=' + encodeURIComponent(VoiceEngine.getVoiceLang()), {
              method: 'POST',
              headers: { 'Content-Type': audioBlob.type || 'audio/webm' },
              body: audioBlob
            }).then(function (r) { return r.json(); }).then(function (d) {
              if (d && d.ok && d.text && input) {
                input.value = d.text;
                handleSendMessage();
              } else {
                showToast(T('本地語音辨識未成功，請再試一次'));
              }
            }).catch(function () {
              showToast(T('語音處理失敗：') + String((err && err.message) || '').slice(0, 40));
            });
          });
        return true;
      },
      onTranscript: function (combinedText) {
        if (input) {
          input.value = combinedText;
          input.style.height = 'auto';
          input.style.height = Math.min(140, input.scrollHeight) + 'px';
        }
      },
      onTranscribing: function (mode) {
        state.isRecording = false;
        state.voiceMode = mode || state.voiceMode;
        state.voiceStatus = 'transcribing';
        var vb = $('btn-voice-input');
        if (vb) vb.classList.remove('recording');
        renderVoiceStatusBar();
      },
      onError: function (errObj) {
        state.voiceSession = null;
        state.isRecording = false;
        state.voiceInterim = '';
        state.voiceSeconds = 0;
        state.voiceStatus = 'error';
        state.voiceError = errObj;
        var vb = $('btn-voice-input');
        if (vb) {
          vb.classList.remove('recording');
          vb.title = T('語音輸入');
        }
        renderVoiceStatusBar();
      },
      onEnd: function (hasNewText) {
        if (state.avatarCtrl) state.avatarCtrl.setUserSpeaking(0);
        state.voiceSession = null;
        state.isRecording = false;
        state.voiceInterim = '';
        state.voiceSeconds = 0;
        if (state.voiceStatus !== 'error') {
          state.voiceStatus = 'idle';
        }
        var vb = $('btn-voice-input');
        if (vb) {
          vb.classList.remove('recording');
          vb.title = T('語音輸入');
        }
        renderVoiceStatusBar();
        if (hasNewText && VoiceEngine.getAutoSendVoice() && input && input.value.trim() && state.session && !state.session.isComplete) {
          handleSendMessage();
        } else if (input) {
          input.focus();
        }
      }
    });
  }

  // ==================== Password Login Gate ====================
  function syncAuthGateUI() {
    var gate = $('auth-gate');
    var errEl = $('auth-error');
    var pwdEl = $('auth-password');
    var authed = !AuthGate || !AuthGate.isAuthenticated || AuthGate.isAuthenticated();
    if (document.body) {
      document.body.classList.toggle('auth-locked', !authed);
    }
    if (gate) gate.classList.toggle('hidden', authed);
    if (!authed) {
      if (errEl) errEl.classList.add('hidden');
      if (pwdEl) {
        pwdEl.value = '';
        setTimeout(function () { try { pwdEl.focus(); } catch (e) { /* ignore */ } }, 40);
      }
    }
  }

  // ==================== Init & Global Listeners ====================
  function init() {
    refreshStaticText();
    syncAuthGateUI();

    var authForm = $('auth-form');
    if (authForm && AuthGate) {
      authForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var pwdEl = $('auth-password');
        var remEl = $('auth-remember');
        var errEl = $('auth-error');
        var cardEl = authForm.closest('.auth-card');
        var ok = AuthGate.login(pwdEl ? pwdEl.value : '', remEl ? remEl.checked : true);
        if (ok) {
          if (errEl) errEl.classList.add('hidden');
          syncAuthGateUI();
          showToast('登入成功，歡迎使用！');
        } else {
          if (errEl) {
            errEl.textContent = T('密碼錯誤，請重新輸入');
            errEl.classList.remove('hidden');
          }
          if (cardEl) {
            cardEl.classList.remove('shake');
            void cardEl.offsetWidth;
            cardEl.classList.add('shake');
          }
          if (pwdEl) {
            pwdEl.focus();
            pwdEl.select();
          }
        }
      });
    }
    var authVisBtn = $('btn-auth-toggle-vis');
    if (authVisBtn) {
      authVisBtn.addEventListener('click', function () {
        var pwdEl = $('auth-password');
        if (!pwdEl) return;
        pwdEl.type = pwdEl.type === 'password' ? 'text' : 'password';
        authVisBtn.textContent = pwdEl.type === 'password' ? '👁' : '🙈';
      });
    }
    var authLangTw = $('auth-lang-tw');
    if (authLangTw) {
      authLangTw.addEventListener('click', function () {
        I18n.setLang('zh-TW');
        refreshStaticText();
      });
    }
    var authLangCn = $('auth-lang-cn');
    if (authLangCn) {
      authLangCn.addEventListener('click', function () {
        I18n.setLang('zh-CN');
        refreshStaticText();
      });
    }
    var logoutBtn = $('btn-auth-logout');
    if (logoutBtn && AuthGate) {
      logoutBtn.addEventListener('click', function () {
        clearHandsFreeTimer();
        stopLiveCall(false);
        stopActiveVoice(true);
        stopCaseVoiceRecording(true);
        if (VoiceEngine && VoiceEngine.stopSpeaking) VoiceEngine.stopSpeaking();
        AuthGate.logout();
        syncAuthGateUI();
        showToast('已登出並鎖定系統');
      });
    }

    // Header navigation
    $('btn-brand-home').addEventListener('click', function () { switchView('setup'); });
    var tabs = document.querySelectorAll('.nav-tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener('click', function () {
        switchView(this.getAttribute('data-view'));
      });
    }

    // Language toggle
    $('lang-tw').addEventListener('click', function () {
      I18n.setLang('zh-TW');
      refreshStaticText();
      switchView(state.view);
    });
    $('lang-cn').addEventListener('click', function () {
      I18n.setLang('zh-CN');
      refreshStaticText();
      switchView(state.view);
    });

    // Setup form bindings
    $('cfg-client-name').addEventListener('input', function () { state.config.clientName = this.value; });
    $('cfg-background-note').addEventListener('input', function () { state.config.backgroundNote = this.value; });
    $('cfg-background').addEventListener('change', function () {
      var val = this.value;
      var customBgId = Presets.CUSTOM_BACKGROUND_ID || '__custom__';
      var hadPreset = Boolean(state.selectedPresetId);
      state.editingCustomBgId = '';
      state.config.background = val;
      if (hadPreset && (val === customBgId || val.indexOf('custom_bg_') === 0)) {
        state.config.backgroundNote = '';
      }
      if (val === customBgId) {
        ensureCustomBgDraft();
        state.selectedPresetId = '';
        renderSetupView();
        var lblEl = $('cbg-label');
        if (lblEl) setTimeout(function () { lblEl.focus(); }, 30);
        return;
      }
      var bg = Presets.resolveBackground ? Presets.resolveBackground(state.config) : Presets.findById(Presets.BACKGROUNDS, val);
      state.config.clientName = state.config.dialect === 'hk' ? bg.defaultNameHK : bg.defaultNameMainland;
      if (bg && bg.isCustom) {
        state.config.customBackground = JSON.parse(JSON.stringify(bg));
        if (Avatars) {
          state.config.avatarId = getDefaultAvatarForGender(bg.gender);
          syncVoiceToAvatar(Avatars.getAvatar(state.config.avatarId));
        }
      } else if (Avatars) {
        state.config.avatarId = Avatars.getDefaultAvatarForBackground(val);
        syncVoiceToAvatar(Avatars.getAvatar(state.config.avatarId));
      }
      state.selectedPresetId = '';
      renderSetupView();
    });

    // Custom Background live draft bindings
    var cbgInputIds = ['cbg-label', 'cbg-age', 'cbg-family', 'cbg-assets', 'cbg-pain', 'cbg-health', 'cbg-cover', 'cbg-residency', 'cbg-default-name'];
    for (var cbi = 0; cbi < cbgInputIds.length; cbi++) {
      var cbgEl = $(cbgInputIds[cbi]);
      if (cbgEl) {
        cbgEl.addEventListener('input', function () {
          var prevName = (state.config.customBackground && state.config.customBackground.defaultNameMainland) || '';
          state.config.customBackground = readCustomBgForm();
          if (this.id === 'cbg-default-name') {
            var newName = state.config.customBackground.defaultNameMainland;
            var cnEl = $('cfg-client-name');
            if (cnEl && (!cnEl.value.trim() || cnEl.value.trim() === prevName)) {
              cnEl.value = newName;
              state.config.clientName = newName;
            }
          }
        });
      }
    }
    var cbgGenderEl = $('cbg-gender');
    if (cbgGenderEl) {
      cbgGenderEl.addEventListener('change', function () {
        state.config.customBackground = readCustomBgForm();
        if (Avatars) {
          state.config.avatarId = getDefaultAvatarForGender(this.value);
          syncVoiceToAvatar(Avatars.getAvatar(state.config.avatarId));
        }
        renderSetupView();
      });
    }
    var saveCustomBgBtn = $('btn-save-custom-bg');
    if (saveCustomBgBtn) {
      saveCustomBgBtn.addEventListener('click', function () {
        var formData = readCustomBgForm();
        if (!formData.label) {
          showToast('請先輸入「背景名稱／職業身份」');
          var lbl = $('cbg-label');
          if (lbl) lbl.focus();
          return;
        }
        if (state.editingCustomBgId) formData.id = state.editingCustomBgId;
        var isUpdate = Boolean(state.editingCustomBgId);
        var saved = Presets.saveCustomBackground(formData);
        state.editingCustomBgId = '';
        state.config.background = saved.id;
        state.config.customBackground = JSON.parse(JSON.stringify(saved));
        if (saved.defaultNameMainland) {
          state.config.clientName = state.config.dialect === 'hk' ? saved.defaultNameHK : saved.defaultNameMainland;
        }
        if (Avatars) {
          state.config.avatarId = getDefaultAvatarForGender(saved.gender);
          syncVoiceToAvatar(Avatars.getAvatar(state.config.avatarId));
        }
        state.selectedPresetId = '';
        renderSetupView();
        showToast(isUpdate ? '已更新自訂客戶背景！' : '已儲存自訂客戶背景，之後可直接於選單選用！');
      });
    }
    var editCustomBgBtn = $('btn-edit-custom-bg');
    if (editCustomBgBtn) {
      editCustomBgBtn.addEventListener('click', function () {
        var cur = Presets.resolveBackground(state.config);
        if (!cur || !cur.isCustom) return;
        state.editingCustomBgId = cur.id;
        state.config.customBackground = JSON.parse(JSON.stringify(cur));
        renderSetupView();
        var adv = $('cbg-advanced');
        if (adv && (cur.health || cur.existingCover || cur.residencyFunds)) adv.open = true;
      });
    }
    var cancelEditBgBtn = $('btn-cancel-edit-custom-bg');
    if (cancelEditBgBtn) {
      cancelEditBgBtn.addEventListener('click', function () {
        state.editingCustomBgId = '';
        renderSetupView();
      });
    }
    var deleteCustomBgBtn = $('btn-delete-custom-bg');
    if (deleteCustomBgBtn) {
      deleteCustomBgBtn.addEventListener('click', function () {
        var cur = Presets.resolveBackground(state.config);
        if (!cur || !cur.isCustom || cur.id === Presets.CUSTOM_BACKGROUND_ID) return;
        if (!window.confirm(T('確定要刪除自訂背景「') + cur.label + T('」嗎？'))) return;
        Presets.deleteCustomBackground(cur.id);
        state.editingCustomBgId = '';
        state.config.background = Presets.BACKGROUNDS[0].id;
        var defBg = Presets.BACKGROUNDS[0];
        state.config.clientName = state.config.dialect === 'hk' ? defBg.defaultNameHK : defBg.defaultNameMainland;
        renderSetupView();
        showToast('已刪除該自訂客戶背景');
      });
    }
    $('cfg-primary-module').addEventListener('change', function () {
      state.config.primaryModule = this.value;
      if (state.config.secondaryModule === this.value) state.config.secondaryModule = '';
      state.selectedPresetId = '';
      renderSetupView();
    });
    $('cfg-secondary-module').addEventListener('change', function () {
      state.config.secondaryModule = this.value;
      state.selectedPresetId = '';
    });

    $('btn-save-custom-preset').addEventListener('click', function () {
      var defaultTitle = T(state.config.clientName || '客戶') + '・' + T(Knowledge.getModule(state.config.primaryModule).shortName);
      var name = window.prompt(T('請輸入此自訂預設的名稱：'), defaultTitle);
      if (!name) return;
      var saved = Presets.saveCustomPreset(name.trim(), state.config);
      state.selectedPresetId = saved.id;
      renderSetupView();
      showToast('已儲存自訂預設！');
    });

    $('btn-start-session').addEventListener('click', startNewSession);
    var quickStartBtn = $('btn-quick-start-session');
    if (quickStartBtn) quickStartBtn.addEventListener('click', startNewSession);

    var stepperBtns = document.querySelectorAll('[data-goto-step]');
    for (var sIdx = 0; sIdx < stepperBtns.length; sIdx++) {
      stepperBtns[sIdx].addEventListener('click', function () {
        setSetupStep(Number(this.getAttribute('data-goto-step')));
      });
    }
    var navPairs = [
      ['btn-step-next-1', 2],
      ['btn-step-prev-2', 1],
      ['btn-step-next-2', 3],
      ['btn-step-prev-3', 2],
      ['btn-step-next-3', 4],
      ['btn-step-prev-4', 3]
    ];
    for (var np = 0; np < navPairs.length; np++) {
      (function (id, targetStep) {
        var el = $(id);
        if (el) el.addEventListener('click', function () { setSetupStep(targetStep); });
      })(navPairs[np][0], navPairs[np][1]);
    }

    // Chat listeners
    $('btn-send-msg').addEventListener('click', handleSendMessage);
    $('chat-input').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        handleSendMessage();
      }
    });
    $('chat-input').addEventListener('input', function () {
      this.style.height = 'auto';
      this.style.height = Math.min(140, this.scrollHeight) + 'px';
    });
    $('btn-toggle-hint').addEventListener('click', function () {
      if (!state.session) return;
      if (state.hintRevealedForTurn === state.session.currentTurnIndex) {
        state.hintRevealedForTurn = -1;
      } else {
        state.hintRevealedForTurn = state.session.currentTurnIndex;
      }
      renderChatView();
    });
    $('btn-finish-chat').addEventListener('click', finishAndScoreSession);
    $('btn-view-report-now').addEventListener('click', finishAndScoreSession);
    $('btn-back-setup').addEventListener('click', function () { switchView('setup'); });
    $('btn-voice-input').addEventListener('click', toggleVoiceInput);
    var switchRoleBtn = $('btn-switch-role');
    if (switchRoleBtn) {
      switchRoleBtn.addEventListener('click', toggleSessionRole);
    }
    var liveCallBtn = $('btn-live-call');
    if (liveCallBtn) {
      liveCallBtn.addEventListener('click', startLiveCall);
    }
    var liveCallBarEl = $('live-call-bar');
    if (liveCallBarEl) {
      liveCallBarEl.addEventListener('click', function (ev) {
        var t = ev.target;
        if (!t || !t.closest) return;
        if (t.closest('#btn-live-mute')) {
          if (!state.liveSession || state.isBusy) return;
          state.liveMuted = !state.liveMuted;
          state.liveSession.setMuted(state.liveMuted);
          renderLiveCallBar();
        } else if (t.closest('#btn-live-reconnect')) {
          if (state.isBusy) return;
          showToast('正在重新連線真人通話...');
          stopLiveCall(false, true);
          startLiveCall();
        } else if (t.closest('#btn-live-hangup-score')) {
          if (state.isBusy) {
            showToast('正在生成評分報告，請稍候...');
            return;
          }
          stopLiveCall(true);
        }
      });
    }
    var clientVoiceSel = $('client-voice-select');
    if (clientVoiceSel && VoiceEngine) {
      clientVoiceSel.addEventListener('change', function () {
        VoiceEngine.setClientVoice(this.value);
        showToast('已切換客戶人聲，點擊「朗讀」即可試聽');
        if (state.view === 'chat' && state.session && !state.session.started) {
          renderChatMessagesOnly();
        }
      });
    }
    var ttsBtn = $('btn-toggle-tts');
    if (ttsBtn && VoiceEngine) {
      ttsBtn.addEventListener('click', function () {
        var next = !VoiceEngine.getAutoSpeak();
        VoiceEngine.setAutoSpeak(next);
        if (!next) {
          VoiceEngine.stopSpeaking();
          state.speakingMsgIndex = -1;
        }
        showToast(next ? '已開啟客戶自動語音朗讀' : '已靜音客戶自動朗讀');
        renderChatView();
      });
    }
    var testAudioBtn = $('btn-test-audio');
    if (testAudioBtn && VoiceEngine) {
      testAudioBtn.addEventListener('click', testAudioOutput);
    }
    var autoSendChk = $('chk-auto-send-voice');
    if (autoSendChk && VoiceEngine) {
      autoSendChk.addEventListener('change', function () {
        VoiceEngine.setAutoSendVoice(this.checked);
      });
    }
    var handsFreeChk = $('chk-hands-free');
    if (handsFreeChk && VoiceEngine && VoiceEngine.setHandsFreeMode) {
      handsFreeChk.addEventListener('change', function () {
        var enabled = Boolean(this.checked);
        VoiceEngine.setHandsFreeMode(enabled);
        state.handsFreeSuppressed = false;
        clearHandsFreeTimer();
        showToast(enabled ? '已開啟免按鍵連續對談（客戶講完會自動接聽）' : '已關閉免按鍵連續對談');
        if (state.view === 'chat' && state.session && !state.session.started) {
          renderChatMessagesOnly();
        }
      });
    }
    var voiceLangSel = $('voice-lang-select');
    if (voiceLangSel && VoiceEngine) {
      voiceLangSel.addEventListener('change', function () {
        VoiceEngine.setVoiceLang(this.value);
        showToast('已切換語音輸入語言');
      });
    }
    if (VoiceEngine && VoiceEngine.setAudioLevelListener) {
      VoiceEngine.setAudioLevelListener(function (level, isRealAudio, spread) {
        if (state.avatarCtrl) {
          state.avatarCtrl.setAudioLevel(level, isRealAudio, spread);
        }
      });
    }
    var toggleAvatarDrawerBtn = $('btn-toggle-avatar-drawer');
    if (toggleAvatarDrawerBtn) {
      toggleAvatarDrawerBtn.addEventListener('click', function () {
        state.avatarDrawerOpen = !state.avatarDrawerOpen;
        syncAvatarStage();
      });
    }
    var openCasesChip = $('btn-setup-open-cases');
    if (openCasesChip) {
      openCasesChip.addEventListener('click', function () { switchView('cases'); });
    }
    if (VoiceEngine && VoiceEngine.detectLocalServer) {
      VoiceEngine.detectLocalServer(true).then(function (caps) {
        if (caps && caps.appVersion && caps.appVersion !== APP_VERSION) {
          showToast('偵測到系統已更新，請按 Cmd+Shift+R 重新整理頁面');
        }
        if (CaseLibrary && CaseLibrary.syncFromServer) {
          CaseLibrary.syncFromServer().then(function () {
            if (state.view === 'cases') renderCasesView();
            if (state.view === 'chat' && state.session) renderChatCasesCard(state.session);
          });
        }
        if (state.view === 'chat') renderChatView();
      });
    }

    // AI Modal listeners
    $('btn-open-ai-modal').addEventListener('click', openAIModal);
    $('btn-close-ai-modal').addEventListener('click', closeAIModal);
    $('btn-cancel-ai-modal').addEventListener('click', closeAIModal);
    $('ai-modal').addEventListener('click', function (ev) {
      if (ev.target === $('ai-modal')) closeAIModal();
    });
    var providerRadios = document.querySelectorAll('input[name="ai-provider"]');
    for (var p = 0; p < providerRadios.length; p++) {
      providerRadios[p].addEventListener('change', syncAIModalFields);
    }
    $('btn-test-ai').addEventListener('click', function () {
      var candidate = {
        provider: getSelectedProviderInModal(),
        apiKey: $('ai-api-key').value.trim(),
        model: $('ai-model').value.trim(),
        baseUrl: $('ai-base-url').value.trim(),
        qwenRegion: $('ai-qwen-region') ? $('ai-qwen-region').value : 'intl',
        qwenLiveModel: $('ai-qwen-live-model') ? $('ai-qwen-live-model').value.trim() : 'qwen-audio-4-live',
        qwenWorkspaceId: $('ai-qwen-workspace') ? $('ai-qwen-workspace').value.trim() : '',
        qwenVoice: $('ai-qwen-voice') ? $('ai-qwen-voice').value : 'auto',
        qwenWsProxyUrl: $('ai-qwen-proxy') ? $('ai-qwen-proxy').value.trim() : ''
      };
      var resBox = $('ai-test-result');
      resBox.classList.remove('hidden');
      resBox.style.background = '#F3EFE8';
      resBox.style.color = '#374151';
      resBox.textContent = T('正在測試連線...');
      AIEngine.testConnection(candidate).then(function (r) {
        resBox.style.background = r.ok ? 'var(--hf-emerald-soft)' : 'var(--hf-danger-soft)';
        resBox.style.color = r.ok ? 'var(--hf-emerald)' : 'var(--hf-danger)';
        resBox.textContent = T(r.message);
      });
    });
    $('btn-save-ai').addEventListener('click', function () {
      var saved = AIEngine.saveSettings({
        provider: getSelectedProviderInModal(),
        apiKey: $('ai-api-key').value.trim(),
        model: $('ai-model').value.trim(),
        baseUrl: $('ai-base-url').value.trim(),
        qwenRegion: $('ai-qwen-region') ? $('ai-qwen-region').value : 'intl',
        qwenLiveModel: $('ai-qwen-live-model') ? $('ai-qwen-live-model').value.trim() : 'qwen-audio-4-live',
        qwenWorkspaceId: $('ai-qwen-workspace') ? $('ai-qwen-workspace').value.trim() : '',
        qwenVoice: $('ai-qwen-voice') ? $('ai-qwen-voice').value : 'auto',
        qwenWsProxyUrl: $('ai-qwen-proxy') ? $('ai-qwen-proxy').value.trim() : ''
      });
      updateEngineBadge();
      if (state.session && !state.session.isComplete) {
        state.session.engineMode = AIEngine.isAIActive() ? 'ai' : 'offline';
        renderChatView();
      }
      closeAIModal();
      showToast(saved.provider === 'offline' ? '已切換為免 API Key 離線模式' : '已儲存 AI 設定並啟用真 AI 模式');
    });

    renderSetupView();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
