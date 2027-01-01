(function (global) {
  'use strict';

  var VOICE_LANG_KEY = 'hf_trainer_voice_lang';
  var AUTO_SPEAK_KEY = 'hf_trainer_auto_speak';
  var AUTO_SEND_VOICE_KEY = 'hf_trainer_auto_send_voice';
  var HANDS_FREE_KEY = 'hf_trainer_hands_free';
  var CLIENT_VOICE_KEY = 'hf_trainer_client_voice';

  var VOICE_LANGS = [
    { id: 'zh-HK', label: '粵語', shortLabel: '粵' },
    { id: 'zh-CN', label: '普通話', shortLabel: '普' },
    { id: 'zh-TW', label: '國語', shortLabel: '國' }
  ];

  var CLIENT_VOICES = [
    { id: 'auto', label: '✨ 自動真人發聲（優先 AI 真人情感聲）' },
    { id: 'ai:Charon', label: '✨ AI 真人沉穩男聲（Charon）' },
    { id: 'ai:Puck', label: '✨ AI 真人隨和男聲（Puck）' },
    { id: 'ai:Aoede', label: '✨ AI 真人自然女聲（Aoede）' },
    { id: 'ai:Kore', label: '✨ AI 真人知性女聲（Kore）' },
    { id: 'zh-HK-WanLungNeural', label: '免費標準・粵語男（雲龍）' },
    { id: 'zh-HK-HiuMaanNeural', label: '免費標準・粵語女（曉曼）' },
    { id: 'zh-CN-YunxiNeural', label: '免費標準・普通話男（雲希）' },
    { id: 'zh-CN-XiaoxiaoNeural', label: '免費標準・普通話女（曉曉）' }
  ];

  // Persistent microphone stream so permission is requested ONCE per session
  var sharedStream = null;
  var capabilities = { localStt: false, localTts: false, neuralTts: false, whisperReady: false, qwenProxyReady: false, qwenProxyPort: 0, appVersion: '', checked: false };
  var capPromise = null;
  var localApiBase = '';
  var aiTtsCooldownUntil = 0;

  function getApiUrl(path) {
    return (localApiBase || '') + path;
  }

  function getLocalApiBase() {
    return localApiBase;
  }

  // In-memory TTS cache storing { blob, engine, voice } (instant replay for repeated clicks)
  var ttsCache = {};
  var ttsCacheKeys = [];

  // Primary Web Audio playback state (proven audible across Chrome/Safari/WebViews)
  var playbackCtx = null;
  var activeSourceNode = null;
  var activeEndTimer = null;
  var playStartCtxTime = 0;

  // Fallback HTML5 audio element state
  var activeAudio = null;
  var activeAudioUrl = '';
  var activeSpeaking = false;
  var activeSpeakCallbacks = null;
  var speakRunSeq = 0;

  // Envelope lip-sync state (NEVER hijacks activeAudio via createMediaElementSource!)
  var speechLevelListener = null;
  var ttsMeterRaf = 0;
  var activeEnvelope = null;

  function setAudioLevelListener(fn) {
    speechLevelListener = typeof fn === 'function' ? fn : null;
  }

  function computeAudioStats(samples) {
    if (!samples || !samples.length) return { peak: 0, rms: 0 };
    var peak = 0;
    var sumSq = 0;
    for (var i = 0; i < samples.length; i++) {
      var v = samples[i];
      var av = v < 0 ? -v : v;
      if (av > peak) peak = av;
      sumSq += v * v;
    }
    return { peak: peak, rms: Math.sqrt(sumSq / samples.length) };
  }

  function ensurePlaybackContext() {
    var AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!playbackCtx || playbackCtx.state === 'closed') {
      try {
        playbackCtx = new AudioCtx();
      } catch (e) {
        playbackCtx = null;
        return null;
      }
    }
    return playbackCtx;
  }

  function unlockAudio() {
    var ctx = ensurePlaybackContext();
    if (ctx) {
      try {
        if (ctx.state === 'suspended' && ctx.resume) {
          ctx.resume().catch(function () {});
        }
        // Start a 1-sample silent buffer synchronously inside the user gesture
        var silentBuf = ctx.createBuffer(1, 1, ctx.sampleRate || 24000);
        var silentSrc = ctx.createBufferSource();
        silentSrc.buffer = silentBuf;
        silentSrc.connect(ctx.destination);
        silentSrc.start(0);
      } catch (e) { /* ignore */ }
    }
    try {
      if (typeof Audio !== 'undefined' && !activeAudio) {
        activeAudio = new Audio();
        activeAudio.preload = 'auto';
        activeAudio.volume = 1.0;
        activeAudio.muted = false;
      } else if (activeAudio) {
        activeAudio.volume = 1.0;
        activeAudio.muted = false;
      }
    } catch (e) { /* ignore */ }
  }

  function playTestTone() {
    unlockAudio();
    var ctx = ensurePlaybackContext();
    if (!ctx) return { ok: false, reason: 'no-audio-context' };
    try {
      if (ctx.state === 'suspended' && ctx.resume) {
        ctx.resume().catch(function () {});
      }
      var now = ctx.currentTime;
      var freqs = [
        { f: 523.25, t: 0.0, d: 0.11 },
        { f: 659.25, t: 0.12, d: 0.14 }
      ];
      for (var i = 0; i < freqs.length; i++) {
        var note = freqs[i];
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.f, now + note.t);
        gain.gain.setValueAtTime(0.0001, now + note.t);
        gain.gain.exponentialRampToValueAtTime(0.14, now + note.t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note.t + note.d);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + note.t);
        osc.stop(now + note.t + note.d + 0.02);
      }
      return { ok: true, state: ctx.state };
    } catch (e) {
      return { ok: false, reason: String((e && e.message) || e) };
    }
  }

  function extractAudioEnvelopeFromSamples(samples, sampleRate, fps) {
    var data = samples || new Float32Array(0);
    var sr = Number(sampleRate) || 24000;
    var rate = Number(fps) || 60;
    var hop = Math.max(1, Math.round(sr / rate));
    var frames = Math.ceil(data.length / hop);
    var energy = new Float32Array(frames);
    var spread = new Float32Array(frames);
    var peakRms = 0.08;
    var rmsArr = new Float32Array(frames);

    for (var f = 0; f < frames; f++) {
      var start = f * hop;
      var end = Math.min(data.length, start + hop);
      var sumSq = 0;
      var zc = 0;
      var prev = data[start] || 0;
      for (var i = start; i < end; i++) {
        var v = data[i];
        sumSq += v * v;
        if ((v >= 0 && prev < 0) || (v < 0 && prev >= 0)) zc++;
        prev = v;
      }
      var len = Math.max(1, end - start);
      var rms = Math.sqrt(sumSq / len);
      rmsArr[f] = rms;
      if (rms > peakRms) peakRms = rms;
      // Zero-crossing ratio approximates rounded 'o/u' (-1) vs bright 'i/s' (+1)
      var zcr = zc / len;
      spread[f] = Math.max(-1, Math.min(1, (zcr - 0.08) * 6.5));
    }

    var floor = 0.012;
    var normDen = Math.max(0.06, peakRms * 0.78);
    for (var k = 0; k < frames; k++) {
      var g = rmsArr[k] - floor;
      if (g <= 0) {
        energy[k] = 0;
      } else {
        energy[k] = Math.pow(Math.max(0, Math.min(1, g / normDen)), 0.78);
      }
    }
    return { energy: energy, spread: spread, fps: rate };
  }

  function stopTtsMeter() {
    if (ttsMeterRaf && typeof cancelAnimationFrame === 'function') {
      try { cancelAnimationFrame(ttsMeterRaf); } catch (e) { /* ignore */ }
      ttsMeterRaf = 0;
    }
    activeEnvelope = null;
    if (speechLevelListener) speechLevelListener(0, false, 0);
  }

  function startEnvelopeMeterFromBuffer(audioBuffer, myRunId) {
    stopTtsMeter();
    activeEnvelope = null;
    if (audioBuffer && audioBuffer.getChannelData) {
      try {
        activeEnvelope = extractAudioEnvelopeFromSamples(audioBuffer.getChannelData(0), audioBuffer.sampleRate, 60);
      } catch (e) {
        activeEnvelope = null;
      }
    }
    if (typeof requestAnimationFrame !== 'function') {
      if (speechLevelListener) speechLevelListener(0.55, false, 0);
      return;
    }
    function tick() {
      if (!activeSpeaking || speakRunSeq !== myRunId) {
        stopTtsMeter();
        return;
      }
      if (activeEnvelope && playbackCtx) {
        var elapsed = Math.max(0, (playbackCtx.currentTime || 0) - playStartCtxTime);
        var idx = Math.floor(elapsed * activeEnvelope.fps);
        if (idx >= 0 && idx < activeEnvelope.energy.length) {
          if (speechLevelListener) speechLevelListener(activeEnvelope.energy[idx], true, activeEnvelope.spread[idx]);
        } else {
          if (speechLevelListener) speechLevelListener(0, true, 0);
        }
      } else {
        if (speechLevelListener) speechLevelListener(0.55, false, 0);
      }
      ttsMeterRaf = requestAnimationFrame(tick);
    }
    ttsMeterRaf = requestAnimationFrame(tick);
  }

  function startPassiveEnvelopeMeter(blob, myRunId) {
    stopTtsMeter();
    activeEnvelope = null;

    var ctx = ensurePlaybackContext();
    if (ctx && blob && typeof blob.arrayBuffer === 'function') {
      try {
        blob.arrayBuffer().then(function (ab) {
          if (speakRunSeq !== myRunId || !ctx) return;
          return ctx.decodeAudioData(ab.slice(0));
        }).then(function (decoded) {
          if (!decoded || speakRunSeq !== myRunId) return;
          activeEnvelope = extractAudioEnvelopeFromSamples(decoded.getChannelData(0), decoded.sampleRate, 60);
        }).catch(function () {
          // Keep smooth syllable-cadence fallback while real audio plays uninterrupted
        });
      } catch (e) { /* non-fatal */ }
    }

    if (typeof requestAnimationFrame !== 'function') {
      if (speechLevelListener) speechLevelListener(0.55, false, 0);
      return;
    }

    function tick() {
      if (!activeSpeaking || speakRunSeq !== myRunId) {
        stopTtsMeter();
        return;
      }
      if (activeEnvelope && activeAudio && !activeAudio.paused) {
        var idx = Math.floor((activeAudio.currentTime || 0) * activeEnvelope.fps);
        if (idx >= 0 && idx < activeEnvelope.energy.length) {
          if (speechLevelListener) speechLevelListener(activeEnvelope.energy[idx], true, activeEnvelope.spread[idx]);
        } else {
          if (speechLevelListener) speechLevelListener(0, true, 0);
        }
      } else {
        if (speechLevelListener) speechLevelListener(0.55, false, 0);
      }
      ttsMeterRaf = requestAnimationFrame(tick);
    }
    ttsMeterRaf = requestAnimationFrame(tick);
  }

  function splitSentencesForTTS(text) {
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    if (clean.length <= 28) return [clean];

    // Keep sentence-ending punctuation attached to each clause
    var rawParts = clean.match(/[^。！？!?；;\n]+[。！？!?；;\n]*/g) || [clean];
    var merged = [];
    for (var i = 0; i < rawParts.length; i++) {
      var part = rawParts[i].trim();
      if (!part) continue;
      if (merged.length > 0 && part.length < 8) {
        merged[merged.length - 1] += part;
      } else {
        merged.push(part);
      }
    }
    // Cap to at most 4 chunks so parallel synthesis stays gentle on rate limits
    if (merged.length > 4) {
      var head = merged.slice(0, 3);
      head.push(merged.slice(3).join(''));
      merged = head;
    }
    return merged.filter(Boolean);
  }

  function getNS() {
    return global.SalesTrainer || {};
  }

  function readStorage(key) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        return localStorage.getItem(key);
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function writeStorage(key, val) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(key, val);
      }
    } catch (e) { /* ignore */ }
  }

  function getVoiceLang() {
    var saved = readStorage(VOICE_LANG_KEY);
    if (saved === 'zh-HK' || saved === 'zh-CN' || saved === 'zh-TW') return saved;
    var I18n = getNS().I18n;
    return (I18n && I18n.getLang && I18n.getLang() === 'zh-CN') ? 'zh-CN' : 'zh-HK';
  }

  function setVoiceLang(id) {
    var clean = (id === 'zh-HK' || id === 'zh-CN' || id === 'zh-TW') ? id : 'zh-HK';
    writeStorage(VOICE_LANG_KEY, clean);
    return clean;
  }

  function getAutoSpeak() {
    var raw = readStorage(AUTO_SPEAK_KEY);
    return raw === null ? true : raw === '1';
  }

  function setAutoSpeak(enabled) {
    var clean = Boolean(enabled);
    writeStorage(AUTO_SPEAK_KEY, clean ? '1' : '0');
    return clean;
  }

  function getAutoSendVoice() {
    var raw = readStorage(AUTO_SEND_VOICE_KEY);
    return raw === null ? true : raw === '1';
  }

  function setAutoSendVoice(enabled) {
    var clean = Boolean(enabled);
    writeStorage(AUTO_SEND_VOICE_KEY, clean ? '1' : '0');
    return clean;
  }

  function getHandsFreeMode() {
    return readStorage(HANDS_FREE_KEY) === '1';
  }

  function setHandsFreeMode(enabled) {
    var clean = Boolean(enabled);
    writeStorage(HANDS_FREE_KEY, clean ? '1' : '0');
    return clean;
  }

  function getClientVoice() {
    var saved = readStorage(CLIENT_VOICE_KEY);
    for (var i = 0; i < CLIENT_VOICES.length; i++) {
      if (CLIENT_VOICES[i].id === saved) return saved;
    }
    return 'auto';
  }

  function setClientVoice(id) {
    var clean = 'auto';
    for (var i = 0; i < CLIENT_VOICES.length; i++) {
      if (CLIENT_VOICES[i].id === id) {
        clean = id;
        break;
      }
    }
    writeStorage(CLIENT_VOICE_KEY, clean);
    return clean;
  }

  var FEMALE_VOICE_MAP = {
    'zh-HK-WanLungNeural': 'zh-HK-HiuMaanNeural',
    'zh-CN-YunxiNeural': 'zh-CN-XiaoxiaoNeural',
    'ai:Charon': 'ai:Aoede',
    'ai:Puck': 'ai:Kore'
  };

  var MALE_VOICE_MAP = {
    'zh-HK-HiuMaanNeural': 'zh-HK-WanLungNeural',
    'zh-CN-XiaoxiaoNeural': 'zh-CN-YunxiNeural',
    'ai:Aoede': 'ai:Charon',
    'ai:Kore': 'ai:Puck'
  };

  function matchVoiceToGender(voiceId, gender) {
    var v = String(voiceId || 'auto');
    if (v === 'auto') return 'auto';
    var g = String(gender || '').toLowerCase();
    if (g === 'f' && FEMALE_VOICE_MAP[v]) return FEMALE_VOICE_MAP[v];
    if (g === 'm' && MALE_VOICE_MAP[v]) return MALE_VOICE_MAP[v];
    return v;
  }

  function getCapabilities() {
    return Object.assign({}, capabilities);
  }

  function isLocalOrigin() {
    var loc = global.location;
    if (!loc) return false;
    var h = String(loc.hostname || '').toLowerCase();
    return h === 'localhost' || h === '127.0.0.1';
  }

  function detectLocalServer(force) {
    if (capPromise && !force) return capPromise;
    if (typeof fetch !== 'function') {
      capabilities = { localStt: false, localTts: false, neuralTts: false, whisperReady: false, appVersion: '', checked: true };
      capPromise = Promise.resolve(getCapabilities());
      return capPromise;
    }
    var loc = global.location;
    var isFile = Boolean(loc && loc.protocol === 'file:');
    var isLocal = isLocalOrigin();
    if (!isLocal && !isFile) {
      // Static remote host (e.g. GitHub Pages): do not probe /api/capabilities
      capabilities = { localStt: false, localTts: false, neuralTts: false, whisperReady: false, appVersion: '', checked: true };
      localApiBase = '';
      capPromise = Promise.resolve(getCapabilities());
      return capPromise;
    }
    var candidates = isLocal ? [''] : ['http://127.0.0.1:8765', 'http://127.0.0.1:8766'];

    function probeCandidate(idx) {
      if (idx >= candidates.length) {
        capabilities = { localStt: false, localTts: false, neuralTts: false, whisperReady: false, appVersion: '', checked: true };
        localApiBase = '';
        // Clear cached promise so retries can connect once the local server starts
        capPromise = null;
        return Promise.resolve(getCapabilities());
      }
      var base = candidates[idx];
      return fetch(base + '/api/capabilities', { cache: 'no-store' })
        .then(function (res) {
          if (!res.ok) throw new Error('no capabilities endpoint');
          return res.json();
        })
        .then(function (data) {
          localApiBase = base;
          capabilities = {
            localStt: Boolean(data && data.localStt),
            localTts: Boolean(data && data.localTts),
            neuralTts: Boolean(data && data.neuralTts),
            whisperReady: Boolean(data && data.whisperReady),
            qwenProxyReady: Boolean(data && data.qwenProxyReady),
            qwenProxyPort: Number((data && data.qwenProxyPort) || 0),
            appVersion: String((data && data.appVersion) || ''),
            checked: true
          };
          return getCapabilities();
        })
        .catch(function () {
          return probeCandidate(idx + 1);
        });
    }

    capPromise = probeCandidate(0);
    return capPromise;
  }

  function describeVoiceError(code, hasAIKey) {
    var c = String(code || '').trim();
    var aiTip = hasAIKey
      ? '已設定 AI API Key，可改用「錄音轉文字」模式完成語音輸入。'
      : '建議方法：① 雙擊「啟動練習.command」啟動本地 Whisper 語音伺服器（免 API Key、支援粵語/普通話長句）；② 在對話框按兩下 Mac 鍵盤 Fn 鍵啟用系統離線聽寫；③ 在右上角填入 Gemini / OpenAI API Key 啟用「AI 錄音轉文字」。';

    if (c === 'not-allowed' || c === 'NotAllowedError' || c === 'PermissionDeniedError') {
      return {
        title: '麥克風權限被拒絕',
        detail: '請在網址列左側權限圖示及 macOS「系統設定 → 私隱權與安全性 → 麥克風」允許使用，授權後本分頁會持續保持連線不再重複詢問。',
        canFallbackToRecorder: false
      };
    }
    if (c === 'service-not-allowed') {
      return {
        title: '此視窗不支援線上語音辨識服務',
        detail: '內嵌瀏覽器常停用瀏覽器內建線上語音辨識。' + aiTip,
        canFallbackToRecorder: Boolean(hasAIKey)
      };
    }
    if (c === 'network') {
      return {
        title: '語音辨識連線失敗（網路受限）',
        detail: 'Chromium 的免費線上語音服務無法連線或被目前環境封鎖。' + aiTip,
        canFallbackToRecorder: Boolean(hasAIKey)
      };
    }
    if (c === 'audio-capture' || c === 'NotFoundError' || c === 'DevicesNotFoundError') {
      return {
        title: '找不到可用的麥克風',
        detail: '系統未偵測到麥克風輸入裝置。請確認耳機或麥克風已接妥，並到 macOS「系統設定 → 聲音 → 輸入」選取正確裝置。',
        canFallbackToRecorder: false
      };
    }
    if (c === 'NotReadableError' || c === 'TrackStartError') {
      return {
        title: '麥克風正被其他程式佔用',
        detail: '請先關閉正在使用麥克風的會議軟體或分頁，再重試一次。',
        canFallbackToRecorder: false
      };
    }
    if (c === 'no-speech') {
      return {
        title: '未偵測到清楚的人聲',
        detail: '麥克風已開啟但暫未收到足夠音量。請靠近麥克風說出完整句子後再點停止。',
        canFallbackToRecorder: false
      };
    }
    if (c === 'timeout') {
      return {
        title: '語音辨識服務沒有回應',
        detail: '目前視窗啟動線上語音辨識逾時。' + aiTip,
        canFallbackToRecorder: Boolean(hasAIKey)
      };
    }
    if (c === 'unsupported') {
      return {
        title: '目前環境不支援瀏覽器語音辨識',
        detail: aiTip,
        canFallbackToRecorder: Boolean(hasAIKey)
      };
    }
    return {
      title: '語音輸入無法啟動',
      detail: '錯誤代碼：' + (c || 'unknown') + '。' + aiTip,
      canFallbackToRecorder: Boolean(hasAIKey)
    };
  }

  function assembleTranscript(baseText, finalizedParts, interimText) {
    var base = String(baseText || '').trim();
    var finals = Array.isArray(finalizedParts)
      ? finalizedParts.map(function (s) { return String(s || '').trim(); }).filter(Boolean).join('')
      : '';
    var interim = String(interimText || '').trim();
    var spoken = (finals + interim).trim();
    if (!spoken) return base;
    if (!base) return spoken;
    return base + ' ' + spoken;
  }

  function pickSupportedMimeType() {
    if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
    var candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus'
    ];
    for (var i = 0; i < candidates.length; i++) {
      try {
        if (MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
      } catch (e) { /* ignore */ }
    }
    return '';
  }

  function isSharedStreamLive() {
    if (!sharedStream || !sharedStream.getAudioTracks) return false;
    var tracks = sharedStream.getAudioTracks();
    return tracks.length > 0 && tracks[0].readyState === 'live' && !tracks[0].muted;
  }

  function setStreamEnabled(enabled) {
    if (!sharedStream || !sharedStream.getAudioTracks) return;
    var tracks = sharedStream.getAudioTracks();
    for (var i = 0; i < tracks.length; i++) {
      tracks[i].enabled = Boolean(enabled);
    }
  }

  function acquireMicStream() {
    if (isSharedStreamLive()) {
      setStreamEnabled(true);
      return Promise.resolve(sharedStream);
    }
    if (!global.navigator || !global.navigator.mediaDevices || !global.navigator.mediaDevices.getUserMedia) {
      return Promise.reject({ name: 'unsupported' });
    }
    return global.navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    }).catch(function () {
      return global.navigator.mediaDevices.getUserMedia({ audio: true });
    }).then(function (ms) {
      sharedStream = ms;
      var tracks = ms.getAudioTracks();
      for (var i = 0; i < tracks.length; i++) {
        tracks[i].onended = function () {
          if (sharedStream === ms) sharedStream = null;
        };
      }
      return sharedStream;
    });
  }

  function releaseSharedStream() {
    if (sharedStream) {
      try {
        sharedStream.getTracks().forEach(function (t) { t.stop(); });
      } catch (e) { /* ignore */ }
      sharedStream = null;
    }
  }

  if (typeof global.addEventListener === 'function') {
    global.addEventListener('beforeunload', function () {
      stopSpeaking();
      releaseSharedStream();
    });
  }

  // ==================== Client Voice Output (TTS) ====================
  function clearEndTimer() {
    if (activeEndTimer) {
      clearTimeout(activeEndTimer);
      activeEndTimer = null;
    }
  }

  function stopSpeaking() {
    speakRunSeq += 1;
    var prevCbs = activeSpeakCallbacks;
    activeSpeakCallbacks = null;
    activeSpeaking = false;
    clearEndTimer();
    stopTtsMeter();

    if (activeSourceNode) {
      var sNode = activeSourceNode;
      activeSourceNode = null;
      try { sNode.onended = null; sNode.stop(); } catch (e) { /* ignore */ }
      try { sNode.disconnect(); } catch (e) { /* ignore */ }
    }
    if (activeAudio) {
      try {
        activeAudio.onended = null;
        activeAudio.onerror = null;
        activeAudio.pause();
        activeAudio.currentTime = 0;
      } catch (e) { /* ignore */ }
    }
    if (activeAudioUrl) {
      try { URL.revokeObjectURL(activeAudioUrl); } catch (e) { /* ignore */ }
      activeAudioUrl = '';
    }
    if (global.speechSynthesis && global.speechSynthesis.cancel) {
      try { global.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    }
    if (prevCbs && prevCbs.onEnd) prevCbs.onEnd();
  }

  function isSpeaking() {
    return activeSpeaking;
  }

  function speakWithBrowserTTS(text, options) {
    var opts = options || {};
    if (!global.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      if (opts.onError) opts.onError('unsupported');
      return;
    }
    var utter = new SpeechSynthesisUtterance(text);
    var targetLang = opts.dialect === 'hk' ? 'zh-HK' : 'zh-CN';
    utter.lang = targetLang;
    utter.rate = opts.attitude === 'cold' ? 1.08 : (opts.attitude === 'hesitant' ? 0.94 : 1.0);
    try {
      var voices = global.speechSynthesis.getVoices() || [];
      var pick = null;
      for (var i = 0; i < voices.length; i++) {
        var v = voices[i];
        var vLang = String(v.lang || '').replace('_', '-').toLowerCase();
        if (opts.dialect === 'hk' && (vLang.indexOf('zh-hk') === 0 || /sinji|cantonese/i.test(v.name))) {
          pick = v;
          break;
        }
        if (opts.dialect !== 'hk' && (vLang.indexOf('zh-cn') === 0 || /tingting/i.test(v.name))) {
          pick = v;
          break;
        }
      }
      if (pick) utter.voice = pick;
    } catch (e) { /* ignore */ }

    activeSpeaking = true;
    activeSpeakCallbacks = opts;
    utter.onstart = function () {
      if (speechLevelListener) speechLevelListener(0.55, false);
      if (opts.onStart) opts.onStart();
    };
    utter.onend = function () {
      activeSpeaking = false;
      activeSpeakCallbacks = null;
      stopTtsMeter();
      if (opts.onEnd) opts.onEnd();
    };
    utter.onerror = function () {
      activeSpeaking = false;
      activeSpeakCallbacks = null;
      stopTtsMeter();
      if (opts.onError) opts.onError('browser-tts-error');
    };
    try {
      global.speechSynthesis.speak(utter);
    } catch (e) {
      activeSpeaking = false;
      activeSpeakCallbacks = null;
      if (opts.onError) opts.onError('browser-tts-error');
    }
  }

  function playAudioBlob(blob, opts, fallbackText) {
    if (!activeAudio) activeAudio = new Audio();
    var url = URL.createObjectURL(blob);
    activeAudioUrl = url;
    activeAudio.src = url;
    activeAudio.onended = function () {
      if (activeAudioUrl === url) {
        try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
        activeAudioUrl = '';
      }
      activeSpeaking = false;
      activeSpeakCallbacks = null;
      if (opts.onEnd) opts.onEnd();
    };
    activeAudio.onerror = function () {
      if (activeAudioUrl === url) {
        try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
        activeAudioUrl = '';
      }
      activeSpeaking = false;
      activeSpeakCallbacks = null;
      speakWithBrowserTTS(fallbackText, opts);
    };
    var playPromise = activeAudio.play();
    if (opts.onStart) opts.onStart();
    if (playPromise && playPromise.catch) {
      playPromise.catch(function (err) {
        activeSpeaking = false;
        activeSpeakCallbacks = null;
        if (opts.onError) opts.onError((err && err.name === 'NotAllowedError') ? 'autoplay' : 'play-error');
      });
    }
  }

  function cachePut(key, entry) {
    ttsCache[key] = entry;
    ttsCacheKeys.push(key);
    if (ttsCacheKeys.length > 48) delete ttsCache[ttsCacheKeys.shift()];
  }

  function fetchChunkBlobViaServer(textForTts, voiceId, opts, isRetry) {
    var serverVoice = (voiceId && voiceId.indexOf('ai:') === 0) ? 'auto' : (voiceId || 'auto');
    var gender = String(opts.gender || '').toLowerCase();
    var cacheKey = ['srv', serverVoice, gender, opts.dialect || 'mainland', opts.attitude || 'hesitant', opts.clientName || '', textForTts].join('|');
    if (ttsCache[cacheKey]) return Promise.resolve(ttsCache[cacheKey]);
    return fetch(getApiUrl('/api/tts'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: textForTts,
        dialect: opts.dialect || 'mainland',
        attitude: opts.attitude || 'hesitant',
        clientName: opts.clientName || '',
        gender: gender,
        voiceId: serverVoice
      })
    }).then(function (res) {
      if (!res.ok) throw new Error('TTS HTTP ' + res.status);
      var engine = (res.headers && res.headers.get && res.headers.get('X-TTS-Engine')) || 'edge-neural';
      var voice = (res.headers && res.headers.get && res.headers.get('X-TTS-Voice')) || serverVoice;
      return res.blob().then(function (blob) {
        if (!blob || blob.size < 500) {
          throw new Error('伺服器回傳空白音訊');
        }
        var entry = { blob: blob, engine: engine, voice: voice };
        cachePut(cacheKey, entry);
        return entry;
      });
    }).catch(function (err) {
      if (!isRetry) {
        return new Promise(function (resolve) { setTimeout(resolve, 250); }).then(function () {
          return fetchChunkBlobViaServer(textForTts, voiceId, opts, true);
        });
      }
      throw err;
    });
  }

  function fetchChunkBlob(chunkText, voiceId, shouldTryAI, opts) {
    var I18n = getNS().I18n;
    var AIEngine = getNS().AIEngine;
    var isMandarin = (voiceId.indexOf('zh-CN-') === 0) || (opts.dialect !== 'hk');
    var textForTts = (isMandarin && I18n && I18n.toSimp) ? I18n.toSimp(chunkText) : chunkText;

    if (shouldTryAI) {
      var aiVoiceName = voiceId.indexOf('ai:') === 0 ? voiceId.slice(3) : '';
      var gender = String(opts.gender || '').toLowerCase();
      var aiCacheKey = ['ai', aiVoiceName || 'auto', gender, opts.dialect || 'mainland', opts.mood || '', opts.clientName || '', textForTts].join('|');
      if (ttsCache[aiCacheKey]) return Promise.resolve(ttsCache[aiCacheKey]);
      return AIEngine.synthesizeSpeech(chunkText, {
        dialect: opts.dialect,
        attitude: opts.attitude,
        mood: opts.mood,
        clientName: opts.clientName,
        gender: gender,
        voiceName: aiVoiceName
      }).then(function (res) {
        if (!res || !res.blob || res.blob.size < 500) {
          throw new Error('AI 語音回傳檔案過小');
        }
        var entry = {
          blob: res.blob,
          engine: res.engine || 'ai-tts',
          voice: res.voice || aiVoiceName || 'auto'
        };
        cachePut(aiCacheKey, entry);
        return entry;
      }).catch(function (err) {
        var errMsg = String((err && err.message) || '');
        var is429 = Boolean((err && err.status === 429) || /429/.test(errMsg));
        if (is429) {
          // Cool down Gemini/OpenAI TTS for 3 minutes so subsequent turns go straight to instant Edge Neural voice
          aiTtsCooldownUntil = Date.now() + 180000;
        }
        if (!opts._fallbackNotified && opts.onFallback) {
          opts._fallbackNotified = true;
          opts.onFallback(errMsg || 'AI 語音暫不可用');
        }
        var isLocal = isLocalOrigin();
        if (typeof fetch === 'function') {
          if (capabilities.neuralTts || localApiBase || isLocal) {
            return fetchChunkBlobViaServer(textForTts, 'auto', opts);
          }
          return detectLocalServer(true).then(function (caps) {
            if (caps && (caps.neuralTts || localApiBase)) {
              return fetchChunkBlobViaServer(textForTts, 'auto', opts);
            }
            if (is429) {
              throw new Error('Gemini 語音配額已滿（429），請開啟 http://localhost:8765/index.html 或雙擊「啟動練習.command」啟用免費無限真人語音');
            }
            throw err;
          });
        }
        if (is429) {
          throw new Error('Gemini 語音配額已滿（429），請開啟 http://localhost:8765/index.html 或雙擊「啟動練習.command」啟用免費無限真人語音');
        }
        throw err;
      });
    }

    return fetchChunkBlobViaServer(textForTts, voiceId, opts);
  }

  function resumeCtxWithTimeout(ctx, ms) {
    if (!ctx || ctx.state !== 'suspended' || !ctx.resume) return Promise.resolve();
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) { settled = true; resolve(); }
      }, ms || 600);
      try {
        ctx.resume().then(function () {
          if (!settled) { settled = true; clearTimeout(timer); resolve(); }
        }).catch(function () {
          if (!settled) { settled = true; clearTimeout(timer); resolve(); }
        });
      } catch (e) {
        if (!settled) { settled = true; clearTimeout(timer); resolve(); }
      }
    });
  }

  function playBlobViaHtmlAudio(blob, myRunId) {
    return new Promise(function (resolve, reject) {
      if (speakRunSeq !== myRunId) { resolve('cancelled'); return; }
      if (typeof Audio === 'undefined') { reject(new Error('audio-unavailable')); return; }
      if (!activeAudio) activeAudio = new Audio();
      activeAudio.volume = 1.0;
      activeAudio.muted = false;
      if (activeAudioUrl) {
        try { URL.revokeObjectURL(activeAudioUrl); } catch (e) { /* ignore */ }
        activeAudioUrl = '';
      }
      var url = URL.createObjectURL(blob);
      activeAudioUrl = url;
      activeAudio.src = url;
      activeAudio.onended = function () {
        if (activeAudioUrl === url) {
          try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
          activeAudioUrl = '';
        }
        stopTtsMeter();
        resolve('done');
      };
      activeAudio.onerror = function () {
        if (activeAudioUrl === url) {
          try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
          activeAudioUrl = '';
        }
        stopTtsMeter();
        reject(new Error('audio-decode-error'));
      };
      var p = activeAudio.play();
      startPassiveEnvelopeMeter(blob, myRunId);
      if (p && p.catch) {
        p.catch(function (err) {
          stopTtsMeter();
          reject(err || new Error('play-error'));
        });
      }
    });
  }

  function playBlobOnce(blob, myRunId) {
    if (speakRunSeq !== myRunId) return Promise.resolve('cancelled');
    if (!blob || blob.size < 400) {
      return Promise.reject(new Error('empty-audio'));
    }

    var ctx = ensurePlaybackContext();
    if (ctx && typeof blob.arrayBuffer === 'function' && typeof ctx.decodeAudioData === 'function') {
      return resumeCtxWithTimeout(ctx, 600).then(function () {
        if (speakRunSeq !== myRunId) return 'cancelled';
        if (ctx.state === 'suspended') {
          var apErr = new Error('autoplay');
          apErr.name = 'NotAllowedError';
          throw apErr;
        }
        return blob.arrayBuffer().then(function (ab) {
          if (speakRunSeq !== myRunId) return null;
          return ctx.decodeAudioData(ab.slice(0));
        }).then(function (audioBuffer) {
          if (!audioBuffer || speakRunSeq !== myRunId) return 'cancelled';
          var stats = computeAudioStats(audioBuffer.getChannelData(0));
          if (!audioBuffer.duration || audioBuffer.duration < 0.05 || stats.rms <= 0.0005) {
            throw new Error('audio-silent');
          }
          return new Promise(function (resolve) {
            if (speakRunSeq !== myRunId) { resolve('cancelled'); return; }
            clearEndTimer();
            if (activeSourceNode) {
              try { activeSourceNode.onended = null; activeSourceNode.stop(); activeSourceNode.disconnect(); } catch (e) { /* ignore */ }
              activeSourceNode = null;
            }
            var src = ctx.createBufferSource();
            src.buffer = audioBuffer;
            src.connect(ctx.destination);
            var finished = false;
            var finish = function (status) {
              if (finished) return;
              finished = true;
              clearEndTimer();
              if (activeSourceNode === src) activeSourceNode = null;
              try { src.onended = null; src.disconnect(); } catch (e) { /* ignore */ }
              stopTtsMeter();
              resolve(status);
            };
            src.onended = function () { finish('done'); };
            activeSourceNode = src;
            playStartCtxTime = ctx.currentTime || 0;
            startEnvelopeMeterFromBuffer(audioBuffer, myRunId);
            activeEndTimer = setTimeout(function () {
              finish('done');
            }, Math.ceil((audioBuffer.duration + 2.5) * 1000));
            try {
              src.start(0);
            } catch (startErr) {
              finish('done');
            }
          });
        });
      }).catch(function (err) {
        if (err && (err.name === 'NotAllowedError' || err.message === 'audio-silent' || err.message === 'empty-audio')) {
          throw err;
        }
        // Only fall back to HTML5 <audio> if Web Audio decodeAudioData threw a codec error
        return playBlobViaHtmlAudio(blob, myRunId);
      });
    }

    return playBlobViaHtmlAudio(blob, myRunId);
  }

  function splitForAITts(clean) {
    if (clean.length <= 260) return [clean];
    var parts = clean.match(/[^。！？!?；;\n]+[。！？!?；;\n]*/g) || [clean];
    var mid = Math.ceil(parts.length / 2);
    var first = parts.slice(0, mid).join('').trim();
    var second = parts.slice(mid).join('').trim();
    return [first, second].filter(Boolean);
  }

  function speak(text, options) {
    var opts = Object.assign({}, options || {});
    var clean = String(text || '').trim();
    if (!clean) return;
    stopSpeaking();

    var myRunId = speakRunSeq;
    var loc = global.location;
    var isFile = Boolean(loc && loc.protocol === 'file:');
    var isLocal = isLocalOrigin();
    // Re-probe capabilities only on local/file origins if never checked OR neuralTts not yet discovered
    if (!opts._capRetried && (isLocal || isFile) && (!capabilities.checked || !capabilities.neuralTts)) {
      opts._capRetried = true;
      detectLocalServer(true).then(function () {
        if (speakRunSeq !== myRunId) return;
        speak(clean, opts);
      });
      return;
    }

    var voiceId = opts.voiceId || getClientVoice();
    var AIEngine = getNS().AIEngine;
    var aiReady = Boolean(AIEngine && AIEngine.isAIActive && AIEngine.isAIActive() && AIEngine.synthesizeSpeech);
    var aiCoolingDown = aiTtsCooldownUntil > Date.now();
    var shouldTryAI = !aiCoolingDown && (voiceId === 'auto' || voiceId.indexOf('ai:') === 0) && aiReady;

    if (!shouldTryAI && !((capabilities.neuralTts || Boolean(localApiBase) || isLocal) && typeof fetch === 'function' && (typeof Audio !== 'undefined' || global.AudioContext || global.webkitAudioContext))) {
      if (opts.onError) opts.onError('tts-unavailable', '瀏覽器未支援音訊播放或本地語音伺服器未啟動');
      return;
    }

    // Use 1 (or max 2) chunks for Gemini/OpenAI TTS to avoid 429 bursts; keep fast sentence chunking for local Edge Neural
    var chunks = shouldTryAI ? splitForAITts(clean) : splitSentencesForTTS(clean);
    if (chunks.length === 0) return;

    activeSpeaking = true;
    activeSpeakCallbacks = opts;
    if (opts.onLoading) opts.onLoading(true);

    var chunkPromises = chunks.map(function (ch) {
      return fetchChunkBlob(ch, voiceId, shouldTryAI, opts);
    });

    var started = false;
    function playIndex(idx) {
      if (speakRunSeq !== myRunId) return;
      if (idx >= chunkPromises.length) {
        activeSpeaking = false;
        activeSpeakCallbacks = null;
        if (opts.onEnd) opts.onEnd();
        return;
      }
      chunkPromises[idx].then(function (entry) {
        if (speakRunSeq !== myRunId) return;
        var blob = (entry && entry.blob) ? entry.blob : entry;
        if (!started) {
          started = true;
          if (opts.onLoading) opts.onLoading(false);
          if (opts.onEngine && entry && entry.engine) {
            opts.onEngine({ engine: entry.engine, voice: entry.voice || '' });
          }
          if (opts.onStart) opts.onStart();
        }
        return playBlobOnce(blob, myRunId);
      }).then(function (status) {
        if (status === 'cancelled' || speakRunSeq !== myRunId) return;
        playIndex(idx + 1);
      }).catch(function (err) {
        if (speakRunSeq !== myRunId) return;
        if (!started && opts.onLoading) opts.onLoading(false);
        activeSpeaking = false;
        activeSpeakCallbacks = null;
        var detail = (err && err.message) ? String(err.message) : '';
        if (err && err.name === 'NotAllowedError') {
          if (opts.onError) opts.onError('autoplay', detail);
        } else if (err && err.message === 'audio-silent') {
          if (opts.onError) opts.onError('audio-silent', detail);
        } else {
          if (opts.onError) opts.onError('tts-unavailable', detail);
        }
      });
    }

    playIndex(0);
  }

  // ==================== STT Session Controller ====================
  function createSession() {
    var audioCtx = null;
    var analyser = null;
    var rafId = 0;
    var timerId = null;
    var startedAt = 0;
    var recognition = null;
    var recorder = null;
    var chunks = [];
    var watchdogTimer = null;
    var finalizedParts = [];
    var baseText = '';
    var activeMode = ''; // 'local-whisper' | 'recorder' | 'webspeech'
    var stopped = false;
    var cbs = {};
    var vadHasSpoken = false;
    var vadVoiceStartAt = 0;
    var vadSilenceStartAt = 0;
    var vadRecordingStartAt = 0;

    function stopVolumeMeter() {
      if (rafId) {
        try { cancelAnimationFrame(rafId); } catch (e) { /* ignore */ }
        rafId = 0;
      }
      if (audioCtx) {
        try { audioCtx.close(); } catch (e) { /* ignore */ }
        audioCtx = null;
      }
      analyser = null;
    }

    function stopTimer() {
      if (timerId) {
        clearInterval(timerId);
        timerId = null;
      }
    }

    function startTimer() {
      stopTimer();
      startedAt = Date.now();
      if (cbs.onTick) cbs.onTick(0);
      timerId = setInterval(function () {
        if (stopped) { stopTimer(); return; }
        if (cbs.onTick) cbs.onTick(Math.floor((Date.now() - startedAt) / 1000));
      }, 1000);
    }

    function clearWatchdog() {
      if (watchdogTimer) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
    }

    function pauseMicKeepAlive() {
      // Disable track instead of stopping it so permission stays granted without re-prompting!
      setStreamEnabled(false);
    }

    function fullCleanup() {
      clearWatchdog();
      stopTimer();
      stopVolumeMeter();
      if (recognition) {
        var r = recognition;
        recognition = null;
        try { r.onstart = null; r.onresult = null; r.onerror = null; r.onend = null; r.abort(); } catch (e) { /* ignore */ }
      }
      if (recorder) {
        var mr = recorder;
        recorder = null;
        try { if (mr.state !== 'inactive') mr.stop(); } catch (e) { /* ignore */ }
      }
      pauseMicKeepAlive();
    }

    function startVolumeMeter(mediaStream) {
      var AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx || !mediaStream) return;
      try {
        audioCtx = new AudioCtx();
        if (audioCtx.state === 'suspended' && audioCtx.resume) {
          audioCtx.resume().catch(function () {});
        }
        var src = audioCtx.createMediaStreamSource(mediaStream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        var timeBuf = new Uint8Array(analyser.fftSize);

        function tick() {
          if (stopped || !analyser) return;
          // Time-domain RMS works accurately across all voice pitches & long continuous speeches
          analyser.getByteTimeDomainData(timeBuf);
          var sumSq = 0;
          for (var i = 0; i < timeBuf.length; i++) {
            var s = (timeBuf[i] - 128) / 128;
            sumSq += s * s;
          }
          var rms = Math.sqrt(sumSq / timeBuf.length);
          var level = Math.max(0, Math.min(100, Math.round(rms * 320)));
          if (cbs.onLevel) cbs.onLevel(level);

          if (cbs.autoVad && (activeMode === 'local-whisper' || activeMode === 'recorder') && recorder && recorder.state === 'recording') {
            var now = Date.now();
            if (!vadRecordingStartAt) vadRecordingStartAt = now;
            if (level >= 10) {
              vadSilenceStartAt = 0;
              if (!vadVoiceStartAt) vadVoiceStartAt = now;
              if (!vadHasSpoken && now - vadVoiceStartAt >= 180) {
                vadHasSpoken = true;
                if (cbs.onVadState) cbs.onVadState('speech');
              }
            } else if (level < 6) {
              vadVoiceStartAt = 0;
              if (vadHasSpoken) {
                if (!vadSilenceStartAt) vadSilenceStartAt = now;
                if (now - vadSilenceStartAt >= 2000) {
                  stopped = true;
                  cbs.cancelled = false;
                  if (cbs.onVadState) cbs.onVadState('silence-stop');
                  try { recorder.stop(); } catch (e) { fullCleanup(); if (cbs.onEnd) cbs.onEnd(false); }
                  return;
                }
              }
            }
            if (now - vadRecordingStartAt >= 600000) {
              stopped = true;
              cbs.cancelled = false;
              try { recorder.stop(); } catch (e) { fullCleanup(); if (cbs.onEnd) cbs.onEnd(false); }
              return;
            }
          }
          rafId = requestAnimationFrame(tick);
        }
        rafId = requestAnimationFrame(tick);
      } catch (e) { /* non-fatal */ }
    }

    function hasAI() {
      var AIEngine = getNS().AIEngine;
      return Boolean(AIEngine && AIEngine.isAIActive && AIEngine.isAIActive() && AIEngine.transcribeAudio);
    }

    function fail(code) {
      if (stopped) return;
      stopped = true;
      fullCleanup();
      if (cbs.onError) cbs.onError(describeVoiceError(code, hasAI()));
    }

    function transcribeLocalWhisper(blob) {
      var lang = getVoiceLang();
      return fetch(getApiUrl('/api/stt?lang=' + encodeURIComponent(lang)), {
        method: 'POST',
        headers: { 'Content-Type': blob.type || 'audio/webm' },
        body: blob
      }).then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok || !data || !data.ok) {
            throw new Error((data && data.error) || ('HTTP ' + res.status));
          }
          return String(data.text || '').trim();
        });
      });
    }

    function startRecorderMode(modeName) {
      if (stopped || !sharedStream || typeof MediaRecorder === 'undefined') {
        fail('unsupported');
        return;
      }
      activeMode = modeName; // 'local-whisper' or 'recorder'
      chunks = [];
      var mimeType = pickSupportedMimeType();
      try {
        recorder = mimeType ? new MediaRecorder(sharedStream, { mimeType: mimeType }) : new MediaRecorder(sharedStream);
      } catch (e) {
        fail('unsupported');
        return;
      }

      recorder.ondataavailable = function (ev) {
        if (ev && ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = function () {
        var recordedChunks = chunks.slice();
        var finalMime = (recorder && recorder.mimeType) || mimeType || 'audio/webm';
        recorder = null;
        stopTimer();
        stopVolumeMeter();
        pauseMicKeepAlive();

        if (cbs.cancelled) {
          if (cbs.onEnd) cbs.onEnd(false);
          return;
        }
        if (recordedChunks.length === 0) {
          if (cbs.onError) cbs.onError(describeVoiceError('no-speech', hasAI()));
          return;
        }
        var blob = new Blob(recordedChunks, { type: finalMime });
        if (blob.size < 400) {
          if (cbs.onError) cbs.onError(describeVoiceError('no-speech', hasAI()));
          return;
        }

        var durationSec = startedAt ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : 0;
        if (cbs.onAudioReady && cbs.onAudioReady(blob, durationSec)) {
          return;
        }

        if (cbs.onTranscribing) cbs.onTranscribing(modeName);
        var transcribePromise = modeName === 'local-whisper'
          ? transcribeLocalWhisper(blob)
          : getNS().AIEngine.transcribeAudio(blob, getVoiceLang());

        transcribePromise
          .then(function (text) {
            var clean = String(text || '').trim();
            if (!clean) {
              if (cbs.onError) cbs.onError(describeVoiceError('no-speech', hasAI()));
              return;
            }
            if (cbs.onTranscript) cbs.onTranscript(assembleTranscript(baseText, [clean], ''), true);
            if (cbs.onEnd) cbs.onEnd(true);
          })
          .catch(function (err) {
            if (cbs.onError) {
              cbs.onError({
                title: modeName === 'local-whisper' ? '本地語音轉文字失敗' : 'AI 錄音轉文字失敗',
                detail: String((err && err.message) || err),
                canFallbackToRecorder: false
              });
            }
          });
      };

      try {
        vadHasSpoken = false;
        vadVoiceStartAt = 0;
        vadSilenceStartAt = 0;
        vadRecordingStartAt = Date.now();
        recorder.start(1000);
        startTimer();
        if (cbs.onStart) cbs.onStart(activeMode);
      } catch (e) {
        fail('audio-capture');
      }
    }

    function startWebSpeechMode() {
      var SpeechRec = global.SpeechRecognition || global.webkitSpeechRecognition;
      if (!SpeechRec) {
        fail('unsupported');
        return;
      }

      activeMode = 'webspeech';
      finalizedParts = [];
      var started = false;
      var rec;
      try {
        rec = new SpeechRec();
      } catch (e) {
        fail('unsupported');
        return;
      }

      rec.lang = getVoiceLang();
      rec.continuous = true;
      rec.interimResults = true;
      recognition = rec;

      watchdogTimer = setTimeout(function () {
        if (!started && !stopped) {
          try { rec.onstart = null; rec.onresult = null; rec.onerror = null; rec.onend = null; rec.abort(); } catch (e) { /* ignore */ }
          recognition = null;
          if (hasAI() && sharedStream && typeof MediaRecorder !== 'undefined') {
            startRecorderMode('recorder');
          } else {
            fail('timeout');
          }
        }
      }, 2500);

      rec.onstart = function () {
        if (stopped) return;
        started = true;
        clearWatchdog();
        startTimer();
        if (cbs.onStart) cbs.onStart('webspeech');
      };

      rec.onresult = function (event) {
        if (stopped || !event || !event.results) return;
        var interim = '';
        var finals = [];
        for (var i = 0; i < event.results.length; i++) {
          var res = event.results[i];
          var txt = res && res[0] ? String(res[0].transcript || '') : '';
          if (res.isFinal) finals.push(txt);
          else interim += txt;
        }
        finalizedParts = finals;
        var combined = assembleTranscript(baseText, finalizedParts, interim);
        if (cbs.onInterim) cbs.onInterim(interim, finalizedParts.join(''));
        if (cbs.onTranscript) cbs.onTranscript(combined, false);
      };

      rec.onerror = function (event) {
        clearWatchdog();
        if (stopped) return;
        var code = event && event.error ? event.error : 'unknown';
        if (code === 'aborted') return;
        if ((code === 'network' || code === 'service-not-allowed') && hasAI() && sharedStream && typeof MediaRecorder !== 'undefined') {
          try { rec.onstart = null; rec.onresult = null; rec.onerror = null; rec.onend = null; rec.abort(); } catch (e) { /* ignore */ }
          recognition = null;
          startRecorderMode('recorder');
          return;
        }
        fail(code);
      };

      rec.onend = function () {
        clearWatchdog();
        stopTimer();
        if (recognition === rec) recognition = null;
        if (stopped) return;
        if (activeMode === 'webspeech') {
          stopped = true;
          stopVolumeMeter();
          pauseMicKeepAlive();
          if (cbs.onEnd) cbs.onEnd(finalizedParts.length > 0);
        }
      };

      try {
        rec.start();
      } catch (e) {
        clearWatchdog();
        fail((e && e.name) || 'service-not-allowed');
      }
    }

    return {
      start: function (options) {
        cbs = options || {};
        cbs.cancelled = false;
        baseText = String(cbs.baseText || '').trim();
        stopped = false;

        // Always stop client TTS when salesperson starts speaking
        stopSpeaking();

        detectLocalServer(false).then(function (caps) {
          if (stopped) return;
          var useLocalWhisper = caps.localStt && typeof MediaRecorder !== 'undefined';
          var useAIRecorder = !useLocalWhisper && hasAI() && typeof MediaRecorder !== 'undefined';
          var SpeechRec = global.SpeechRecognition || global.webkitSpeechRecognition;

          if (!useLocalWhisper && !useAIRecorder && !SpeechRec) {
            fail('unsupported');
            return;
          }

          acquireMicStream()
            .then(function (ms) {
              if (stopped) {
                pauseMicKeepAlive();
                return;
              }
              startVolumeMeter(ms);
              if (useLocalWhisper) {
                startRecorderMode('local-whisper');
              } else if (useAIRecorder) {
                startRecorderMode('recorder');
              } else {
                startWebSpeechMode();
              }
            })
            .catch(function (err) {
              fail((err && err.name) || 'not-allowed');
            });
        });
      },
      stop: function (cancelOnly) {
        if (stopped) return;
        cbs.cancelled = Boolean(cancelOnly);
        if ((activeMode === 'local-whisper' || activeMode === 'recorder') && recorder && recorder.state !== 'inactive') {
          stopped = true;
          try { recorder.stop(); } catch (e) { fullCleanup(); if (cbs.onEnd) cbs.onEnd(false); }
          return;
        }
        stopped = true;
        clearWatchdog();
        stopTimer();
        if (recognition) {
          var r = recognition;
          recognition = null;
          try { r.stop(); } catch (e) { /* ignore */ }
        }
        stopVolumeMeter();
        pauseMicKeepAlive();
        if (cbs.onEnd) cbs.onEnd(!cancelOnly && finalizedParts.length > 0);
      },
      getMode: function () {
        return activeMode;
      }
    };
  }

  function transcribeAudioFile(file, voiceLang) {
    if (!file || typeof file.size !== 'number' || file.size <= 0) {
      return Promise.reject(new Error('請選擇有效的語音檔案'));
    }
    if (file.size > 50 * 1024 * 1024) {
      return Promise.reject(new Error('語音檔案不可超過 50MB'));
    }
    var lang = voiceLang || getVoiceLang();
    var nameStr = String(file.name || '');
    var dotIdx = nameStr.lastIndexOf('.');
    var ext = dotIdx !== -1 ? nameStr.slice(dotIdx).toLowerCase() : '';
    if (!/^\.(mp3|m4a|wav|webm|ogg|mp4|aac|flac)$/.test(ext)) ext = '';

    var AIEngine = getNS().AIEngine;
    var hasAI = Boolean(AIEngine && AIEngine.isAIActive && AIEngine.isAIActive() && AIEngine.transcribeAudio);

    return detectLocalServer(!capabilities.localStt).then(function (caps) {
      if (caps && caps.localStt && typeof fetch === 'function') {
        var qs = '?lang=' + encodeURIComponent(lang) + (ext ? '&ext=' + encodeURIComponent(ext) : '');
        return fetch(getApiUrl('/api/stt' + qs), {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file
        }).then(function (res) {
          return res.json().then(function (data) {
            if (!res.ok || !data || !data.ok) {
              throw new Error((data && data.error) || ('HTTP ' + res.status));
            }
            return { text: String(data.text || '').trim(), engine: 'local-whisper' };
          });
        }).catch(function (err) {
          if (hasAI) {
            return AIEngine.transcribeAudio(file, lang).then(function (txt) {
              return { text: String(txt || '').trim(), engine: 'ai-stt' };
            });
          }
          throw err;
        });
      }
      if (hasAI) {
        return AIEngine.transcribeAudio(file, lang).then(function (txt) {
          return { text: String(txt || '').trim(), engine: 'ai-stt' };
        });
      }
      throw new Error('無法辨識語音檔：請啟動本地語音伺服器（啟動練習.command）或設定 AI API Key');
    });
  }

  global.SalesTrainer = global.SalesTrainer || {};
  global.SalesTrainer.VoiceEngine = {
    VOICE_LANGS: VOICE_LANGS,
    CLIENT_VOICES: CLIENT_VOICES,
    getVoiceLang: getVoiceLang,
    setVoiceLang: setVoiceLang,
    getClientVoice: getClientVoice,
    setClientVoice: setClientVoice,
    matchVoiceToGender: matchVoiceToGender,
    getAutoSpeak: getAutoSpeak,
    setAutoSpeak: setAutoSpeak,
    getAutoSendVoice: getAutoSendVoice,
    setAutoSendVoice: setAutoSendVoice,
    getHandsFreeMode: getHandsFreeMode,
    setHandsFreeMode: setHandsFreeMode,
    getCapabilities: getCapabilities,
    getLocalApiBase: getLocalApiBase,
    detectLocalServer: detectLocalServer,
    describeVoiceError: describeVoiceError,
    assembleTranscript: assembleTranscript,
    splitSentencesForTTS: splitSentencesForTTS,
    speak: speak,
    stopSpeaking: stopSpeaking,
    isSpeaking: isSpeaking,
    unlockAudio: unlockAudio,
    playTestTone: playTestTone,
    computeAudioStats: computeAudioStats,
    extractAudioEnvelopeFromSamples: extractAudioEnvelopeFromSamples,
    setAudioLevelListener: setAudioLevelListener,
    acquireMicStream: acquireMicStream,
    setStreamEnabled: setStreamEnabled,
    releaseSharedStream: releaseSharedStream,
    transcribeAudioFile: transcribeAudioFile,
    createSession: createSession
  };
})(typeof window !== 'undefined' ? window : globalThis);
