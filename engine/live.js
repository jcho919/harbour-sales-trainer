(function (global) {
  'use strict';

  var LIVE_MODELS = [
    'models/gemini-2.5-flash-native-audio-preview-12-2025',
    'models/gemini-2.5-flash-native-audio-latest',
    'models/gemini-live-1',
    'models/gemini-2.0-flash-live-001'
  ];

  var LIVE_VOICES = ['Charon', 'Puck', 'Fenrir', 'Aoede', 'Kore', 'Zephyr'];

  var QWEN_LIVE_MODELS = [
    'qwen-audio-4-live',
    'qwen3.8-omni-flash-realtime',
    'qwen-audio-3.1-realtime-plus'
  ];

  var QWEN_LIVE_VOICES = [
    'zhixia', 'yunshu', 'xiaoman', 'wanfeng', 'qingyou', 'poxiao',
    'maiya', 'wulong', 'xuesong', 'tinglan', 'xiyu', 'nanchuan'
  ];

  function resolveQwenVoice(voicePref, gender, clientName) {
    var pref = String(voicePref || '').trim();
    if (pref === 'Ethan') return 'wulong';
    if (pref === 'Cherry') return 'xiaoman';
    var g = String(gender || '').trim().toLowerCase();
    var isFemale = g === 'f' || (g !== 'm' && /小姐|太太|太|女士|媽|妈|姐|妹|琳|美|芳|敏|婷|穎|颖|慧/.test(String(clientName || '')));
    // Auto-recover male avatars if user previously saved the mislabeled female voice "yunshu"
    if (pref === 'yunshu' && !isFemale) return 'wulong';
    if (pref && pref !== 'auto') return pref;
    return isFemale ? 'zhixia' : 'wulong';
  }

  function measurePcmEnergy(floatSamples) {
    if (!floatSamples || !floatSamples.length) return { rms: 0, peak: 0 };
    var sumSq = 0;
    var peak = 0;
    for (var i = 0; i < floatSamples.length; i++) {
      var v = floatSamples[i];
      var av = v < 0 ? -v : v;
      if (av > peak) peak = av;
      sumSq += v * v;
    }
    return { rms: Math.sqrt(sumSq / floatSamples.length), peak: peak };
  }

  function buildQwenOpenerItemPayload(session) {
    var cfg = (session && session.config) || {};
    var userRole = cfg.userRole === 'client' ? 'client' : 'agent';
    var clientName = cfg.clientName || '客戶';
    var openerText = userRole === 'client'
      ? '（電話剛接通，請你以港灣金融資深業務員身份先開口，用 1–2 句自然口語向客戶「' + clientName + '」打招呼開場。）'
      : '（電話剛接通，業務員已經在線上聽你說，請你以買方客戶「' + clientName + '」身份先開口，用 1–2 句簡短自然口語說出開場白或你的第一個顧慮。）';
    return {
      type: 'session.item.create',
      event_id: 'opener_' + Date.now(),
      item: {
        role: 'user',
        type: 'message',
        content: [{ type: 'input_text', text: openerText }]
      }
    };
  }

  function buildQwenLiveWsUrl(settings) {
    var s = settings || {};
    var model = String(s.qwenLiveModel || 'qwen-audio-4-live').trim() || 'qwen-audio-4-live';
    var region = (s.qwenRegion === 'cn' || s.qwenRegion === 'hk') ? s.qwenRegion : 'intl';
    var wsId = String(s.qwenWorkspaceId || '').trim();
    if (wsId) {
      var regionHost = region === 'cn' ? 'cn-beijing' : (region === 'hk' ? 'cn-hongkong' : 'ap-southeast-1');
      return 'wss://' + encodeURIComponent(wsId) + '.' + regionHost + '.maas.aliyuncs.com/api-ws/v1/live?model=' + encodeURIComponent(model);
    }
    var stdHost = region === 'cn' ? 'dashscope.aliyuncs.com' : 'dashscope-intl.aliyuncs.com';
    return 'wss://' + stdHost + '/api-ws/v1/realtime?model=' + encodeURIComponent(model);
  }

  function getQwenAudioAppendType(wsUrl) {
    return String(wsUrl || '').indexOf('/api-ws/v1/live') !== -1
      ? 'session.input_audio.append'
      : 'input_audio_buffer.append';
  }

  function getQwenRelayCandidates(settings, caps) {
    var s = settings || {};
    var customProxy = String(s.qwenWsProxyUrl || '').trim();
    if (customProxy) return [customProxy];
    var list = [];
    if (caps && caps.qwenProxyReady && caps.qwenProxyPort) {
      var capUrl = 'ws://127.0.0.1:' + caps.qwenProxyPort + '/qwen-live';
      list.push(capUrl);
    }
    var defaults = [
      'ws://127.0.0.1:8766/qwen-live',
      'ws://127.0.0.1:8767/qwen-live'
    ];
    for (var i = 0; i < defaults.length; i++) {
      if (list.indexOf(defaults[i]) === -1) list.push(defaults[i]);
    }
    return list;
  }

  function buildQwenSessionUpdatePayload(session, options) {
    var opts = options || {};
    var cfg = (session && session.config) || {};
    var isNativeLive = opts.isNativeLive !== false;
    var voice = resolveQwenVoice(opts.qwenVoice, opts.gender, cfg.clientName);
    var instructions = buildLiveSystemPrompt(session, opts.uiLang);
    if (isNativeLive) {
      return {
        type: 'session.update',
        event_id: 'setup_' + Date.now(),
        session: {
          model: 'beta',
          modalities: ['text', 'audio'],
          voice: voice,
          delegation: { type: 'none' },
          instructions: instructions
        }
      };
    }
    var model = String(opts.model || 'qwen-audio-4-live').trim() || 'qwen-audio-4-live';
    var useSmartTurn = opts.useSmartTurn !== false;
    return {
      type: 'session.update',
      event_id: 'setup_' + Date.now(),
      session: {
        model: model,
        modalities: ['text', 'audio'],
        voice: voice,
        instructions: instructions,
        input_audio_format: 'pcm16',
        output_audio_format: 'pcm16',
        turn_detection: {
          type: useSmartTurn ? 'smart_turn' : 'server_vad'
        }
      }
    };
  }

  var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function getNS() {
    return global.SalesTrainer || {};
  }

  function encodeBase64Bytes(bytes) {
    if (typeof global.btoa === 'function') {
      var bin = '';
      var chunkSize = 0x8000;
      for (var i = 0; i < bytes.length; i += chunkSize) {
        var end = Math.min(i + chunkSize, bytes.length);
        var part = '';
        for (var j = i; j < end; j++) {
          part += String.fromCharCode(bytes[j]);
        }
        bin += part;
      }
      return global.btoa(bin);
    }
    // Pure JS fallback for JSC / non-DOM test environments
    var out = '';
    var len = bytes.length;
    for (var k = 0; k < len; k += 3) {
      var b0 = bytes[k];
      var b1 = k + 1 < len ? bytes[k + 1] : 0;
      var b2 = k + 2 < len ? bytes[k + 2] : 0;
      var n = (b0 << 16) | (b1 << 8) | b2;
      out += B64_CHARS[(n >> 18) & 63];
      out += B64_CHARS[(n >> 12) & 63];
      out += k + 1 < len ? B64_CHARS[(n >> 6) & 63] : '=';
      out += k + 2 < len ? B64_CHARS[n & 63] : '=';
    }
    return out;
  }

  function decodeBase64ToBytes(b64) {
    var clean = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
    if (typeof global.atob === 'function') {
      var bin = global.atob(clean);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return bytes;
    }
    // Pure JS fallback for JSC / non-DOM test environments
    var cleanNoPad = clean.replace(/=+$/, '');
    var outLen = Math.floor((cleanNoPad.length * 3) / 4);
    var out = new Uint8Array(outLen);
    var pos = 0;
    for (var j = 0; j < cleanNoPad.length; j += 4) {
      var c0 = B64_CHARS.indexOf(cleanNoPad[j]);
      var c1 = j + 1 < cleanNoPad.length ? B64_CHARS.indexOf(cleanNoPad[j + 1]) : 0;
      var c2 = j + 2 < cleanNoPad.length ? B64_CHARS.indexOf(cleanNoPad[j + 2]) : 0;
      var c3 = j + 3 < cleanNoPad.length ? B64_CHARS.indexOf(cleanNoPad[j + 3]) : 0;
      if (c0 < 0) c0 = 0;
      if (c1 < 0) c1 = 0;
      if (c2 < 0) c2 = 0;
      if (c3 < 0) c3 = 0;
      var triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
      if (pos < outLen) out[pos++] = (triplet >> 16) & 255;
      if (pos < outLen) out[pos++] = (triplet >> 8) & 255;
      if (pos < outLen) out[pos++] = triplet & 255;
    }
    return out;
  }

  function resolveVoiceName(voicePref, clientName, userRole, gender) {
    var pref = String(voicePref || '');
    if (pref.indexOf('ai:') === 0) {
      var candidate = pref.slice(3);
      if (LIVE_VOICES.indexOf(candidate) !== -1) return candidate;
    }
    var g = String(gender || '').trim().toLowerCase();
    if (g === 'f') return 'Aoede';
    if (g === 'm') return 'Charon';
    if (userRole === 'client') {
      return 'Charon';
    }
    var isFemale = /小姐|太太|太|女士|媽|妈|姐|妹|琳|美|芳|敏|婷|穎|颖|慧/.test(String(clientName || ''));
    return isFemale ? 'Aoede' : 'Charon';
  }

  function downsampleTo16kPcm16(float32Input, inputSampleRate) {
    var input = float32Input || new Float32Array(0);
    var sr = Number(inputSampleRate) || 16000;
    if (input.length === 0) return new Int16Array(0);

    var output;
    if (sr <= 16000 || sr === 16000) {
      output = new Int16Array(input.length);
      for (var i = 0; i < input.length; i++) {
        var s = Math.max(-1, Math.min(1, input[i]));
        output[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
      }
      return output;
    }

    var ratio = sr / 16000;
    var outLen = Math.floor(input.length / ratio);
    output = new Int16Array(outLen);
    var offsetResult = 0;
    var offsetBuffer = 0;
    while (offsetResult < outLen) {
      var nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
      if (nextOffsetBuffer > input.length) nextOffsetBuffer = input.length;
      var accum = 0;
      var count = 0;
      for (var j = offsetBuffer; j < nextOffsetBuffer; j++) {
        accum += input[j];
        count++;
      }
      var avg = count > 0 ? accum / count : 0;
      var clamped = Math.max(-1, Math.min(1, avg));
      output[offsetResult] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }
    return output;
  }

  function int16ToBase64(int16Array) {
    if (!int16Array || int16Array.length === 0) return '';
    var bytes = new Uint8Array(int16Array.buffer, int16Array.byteOffset, int16Array.byteLength);
    return encodeBase64Bytes(bytes);
  }

  function pcm16Base64ToFloat32(base64) {
    var bytes = decodeBase64ToBytes(base64);
    var sampleCount = Math.floor(bytes.length / 2);
    var out = new Float32Array(sampleCount);
    var view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
    for (var i = 0; i < sampleCount; i++) {
      var s = view.getInt16(i * 2, true);
      out[i] = s < 0 ? s / 0x8000 : s / 0x7fff;
    }
    return out;
  }

  function buildCustomerObjectionHints(session) {
    var cfg = (session && session.config) || {};
    var isHK = cfg.dialect === 'hk';
    var mods = [];
    if (session && session.primaryModule) mods.push(session.primaryModule);
    if (session && session.secondaryModule) mods.push(session.secondaryModule);

    var lines = [];
    for (var i = 0; i < mods.length; i++) {
      var m = mods[i];
      if (!m || !m.name) continue;
      lines.push('・主題：' + m.name);
      var scenarios = Array.isArray(m.qaScenarios) ? m.qaScenarios : [];
      var maxQ = Math.min(4, scenarios.length);
      for (var j = 0; j < maxQ; j++) {
        var sc = scenarios[j];
        var q = isHK ? (sc.clientPromptHK || sc.clientPromptMainland) : (sc.clientPromptMainland || sc.clientPromptHK);
        if (q) lines.push('  - 你可能關心的疑問：' + String(q).trim().slice(0, 70));
      }
    }
    return lines.join('\n');
  }

  function buildLiveSystemPrompt(session, uiLang) {
    var AIEngine = getNS().AIEngine;
    var cfg = (session && session.config) || {};
    var att = (session && session.attitude) || {};
    var intr = (session && session.interest) || {};
    var bg = (session && session.background) || {};
    var pMod = (session && session.primaryModule) || {};
    var sMod = session && session.secondaryModule;
    var isHK = cfg.dialect === 'hk';
    var userRole = cfg.userRole === 'client' ? 'client' : 'agent';
    var clientName = cfg.clientName || '客戶';

    var scriptNote = uiLang === 'zh-CN'
      ? '轉寫與對話概念以簡體中文為主。'
      : '轉寫與對話概念以繁體中文為主。';

    if (userRole === 'client') {
      var advisorDialect = isHK
        ? '【語音口吻】你是一位香港資深財富管理顧問，講最地道自然、專業沉穩的香港粵語口語（例如「明白你嘅擔心」「其實係咁樣」「穩陣好多」「不如我哋睇返數據」），帶自然呼吸停頓，絕非機械播音腔。'
        : '【語音口吻】你是一位港灣資深財富管理顧問，講自然親切、專業沉穩的日常普通話口語（例如「理解您的顧慮」「其實是這樣的」「我給您舉個例子」），帶自然停頓，絕非新聞播音腔。';
      var knowledge = (AIEngine && AIEngine.buildKnowledgeContext)
        ? AIEngine.buildKnowledgeContext(session)
        : '';

      return [
        '【最高優先級角色鎖定——MDRT 資深業務員示範模式！】',
        '- 你（AI）是「港灣家族辦公室」資深 MDRT 保險理財顧問（業務員）。',
        '- 麥克風說話的人類用戶是你的潛在客戶「' + clientName + '」（你正在服務與解答疑問的客戶）。',
        '- 絕對禁止互換角色！不要假裝自己是客戶。',
        '',
        '【客戶背景檔案（你正在接待這位客戶）】',
        '- 稱呼：' + clientName,
        '- 態度類型：' + (att.label || ''),
        '- 興趣程度：' + (intr.label || ''),
        '- 工作與家庭背景：' + (bg.label || '') + (bg.age ? '，年齡：' + bg.age + ' 歲' : '') + (bg.family ? '，' + bg.family : '') + (bg.assets ? '，資產：' + bg.assets : '') + (bg.painPoint ? '，痛點：' + bg.painPoint : ''),
        bg.health ? '- 健康與核保狀況：' + bg.health : '',
        bg.existingCover ? '- 現有保障／競品對比：' + bg.existingCover : '',
        bg.residencyFunds ? '- 資金與身份背景：' + bg.residencyFunds : '',
        cfg.backgroundNote ? '- 補充背景細節：' + cfg.backgroundNote : '',
        '- 關注產品/議題：' + (pMod.name || '') + (sMod && sMod.name ? ' ＋ ' + sMod.name : ''),
        advisorDialect,
        scriptNote,
        '',
        '【權威 54 頁團隊手冊知識（請用真實數據與經典比喻專業應對）】',
        knowledge,
        '',
        '【示範應對規則】',
        '1. 全程保持資深顧問身份，絕不輸出 JSON、Markdown、標題或括號動作描寫。',
        '2. 像打真實電話一樣簡潔有力：每次回覆控制在 1–3 句自然口語（約 25–70 字），結構遵循「先同理心認同 → 用數據/比喻精準解答 → 適度反問引導需求」。',
        '3. 嚴守合規紅線：絕不承諾或默許返佣（香港違法）、絕不教唆隱瞞病史、清楚區分保證與非保證收益、絕不無依據說友商會倒閉。',
        '4. 若參考知識中附有「團隊共享實戰案例庫」，在契合客戶疑問的適當時機自然引用（例如「我之前有個跟你情況很像的客戶……」）。',
        '5. 客戶一開口打斷你時，立刻停下來認真傾聽。',
        '6. 電話接通或收到開場提示時，請立即主動先說 1–2 句自然簡短的開場問候。'
      ].filter(Boolean).join('\n');
    }

    // Default: userRole === 'agent' (AI = 買方客戶, User = 業務員)
    var clientDialect = isHK
      ? '【語音口吻】你是一位真實香港客戶，講最地道自然的香港粵語口語（例如「唔係」「點解」「幾好」「穩陣」「睇吓」「咁即係點」「老實講」），帶自然呼吸停頓，絕對不要像書面朗讀、機械播音腔或新聞主播。'
      : '【語音口吻】你是一位真實內地客戶，講最地道自然的日常口語普通話（例如「嗯」「等等」「那意思就是」「說實話」「我再想想」），帶自然停頓與語氣變化，絕對不要像念說明書或新聞播音腔。';

    var objectionHints = buildCustomerObjectionHints(session);

    return [
      '【最高優先級角色鎖定——絕對禁止互換角色！】',
      '- 你（AI）是買方客戶「' + clientName + '」（被推銷的一方）。',
      '- 麥克風說話的人類用戶是「港灣家族辦公室」的業務員（向你推銷的一方）。',
      '- 嚴格禁止你變成業務員、顧問或客服！絕對不要自稱港灣金融、不要主動推銷產品、不要問「請問有什麼可以幫你」或背誦產品賣點！',
      '',
      '【嚴格客戶人設】',
      '- 稱呼：' + clientName,
      '- 態度類型：' + (att.label || '') + (att.aiInstruction ? '（' + att.aiInstruction + '）' : ''),
      '- 興趣程度：' + (intr.label || ''),
      '- 工作與家庭背景：' + (bg.label || '') + (bg.age ? '，年齡：' + bg.age + ' 歲' : '') + (bg.family ? '，' + bg.family : '') + (bg.assets ? '，資產：' + bg.assets : '') + (bg.painPoint ? '，痛點：' + bg.painPoint : ''),
      bg.health ? '- 健康與核保狀況：' + bg.health : '',
      bg.existingCover ? '- 現有保障／競品對比：' + bg.existingCover : '',
      bg.residencyFunds ? '- 資金與身份背景：' + bg.residencyFunds : '',
      cfg.backgroundNote ? '- 補充背景細節：' + cfg.backgroundNote : '',
      '- 你這次感興趣/有疑問的主題：' + (pMod.name || '') + (sMod && sMod.name ? ' ＋ ' + sMod.name : ''),
      clientDialect,
      scriptNote,
      '',
      '【你作為客戶可能會提出的疑問方向（不要一次問完，也絕不要自己回答這些問題）】',
      objectionHints,
      '',
      '【真人電話演技核心規則】',
      '1. 全程 100% 保持買方客戶身份，絕對不要跳出角色當老師、不要打分、不要輸出任何 JSON、Markdown 或括號動作描寫。',
      '2. 說話要像真實打電話一樣短促自然：每次回覆嚴格控制在 1–2 句口語（約 15–40 字），說完就停下來等業務員接話，讓對話節奏快速來回。',
      '3. 必須緊扣業務員剛才說的具體內容即時反應：被問問題就按人設如實答；業務員講得有道理或舉了具體數據比喻，語氣就自然放鬆一點再追問下一層；講得空泛、答非所問或太急促推銷，就當場打斷、表達懷疑或不耐煩。',
      '4. 若業務員踩到合規紅線（承諾返佣、教唆隱瞞病史、把非保證收益說成 100% 保證、亂說友商會倒閉），立刻表現警覺、反感並直接質疑對方。',
      '5. 對方一開口打斷你時，立刻停下來認真聽對方說。',
      '6. 電話接通或收到開場提示時，請立即主動先說 1–2 句自然簡短的開場白或第一個顧慮。'
    ].filter(Boolean).join('\n');
  }

  function sanitizeLiveTranscript(text) {
    var s = String(text || '');
    s = s.replace(/\uFFFD/g, '');
    s = s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, '');
    // Strip common Live API non-speech tokens
    s = s.replace(/<\s*(noise|laughter|inaudible|silence|music|cough|sigh|applause)\s*>/gi, '');
    s = s.replace(/\[\s*(noise|laughter|inaudible|silence|music|applause)\s*\]/gi, '');
    // Collapse runaway 5+ single char or 4+ short phrase repetition loops
    s = s.replace(/(.)\1{4,}/g, '$1$1');
    s = s.replace(/(.{2,10}?)\1{3,}/g, '$1');
    return s;
  }

  function buildSetupPayload(session, options) {
    var opts = options || {};
    var model = opts.model || LIVE_MODELS[0];
    var userRole = (session && session.config && session.config.userRole === 'client') ? 'client' : 'agent';
    var gender = String(opts.gender || '').trim().toLowerCase();
    if (!gender && session && session.config && session.config.avatarId) {
      var Avatars = getNS().Avatars;
      if (Avatars && Avatars.getAvatar) {
        gender = String((Avatars.getAvatar(session.config.avatarId) || {}).gender || '').toLowerCase();
      }
    }
    var voiceName = resolveVoiceName(opts.voicePref, session && session.config ? session.config.clientName : '', userRole, gender);
    var setup = {
      model: model,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: voiceName
            }
          }
        }
      },
      systemInstruction: {
        parts: [{ text: buildLiveSystemPrompt(session, opts.uiLang) }]
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {}
    };
    if (!opts.minimalSetup) {
      setup.contextWindowCompression = { slidingWindow: {} };
      setup.sessionResumption = opts.resumptionHandle ? { handle: String(opts.resumptionHandle) } : {};
      setup.realtimeInputConfig = {
        automaticActivityDetection: {
          endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
          silenceDurationMs: 1400
        }
      };
    }
    return { setup: setup };
  }

  function buildHandoffPayload(session) {
    var cfg = (session && session.config) || {};
    var userRole = cfg.userRole === 'client' ? 'client' : 'agent';
    var msgs = (session && session.messages) || [];

    if (msgs.length === 0) {
      var openerPrompt = userRole === 'client'
        ? '（電話剛接通，請你以港灣金融資深業務員身份用 1–2 句自然口語向客戶打招呼開場）'
        : '（電話剛接通，業務員已經接起電話在聽你說。請你以客戶身份用 1–2 句自然口語直接說出你的第一句話或顧慮）';
      return {
        clientContent: {
          turns: [{
            role: 'user',
            parts: [{ text: openerPrompt }]
          }],
          turnComplete: true
        }
      };
    }

    var recent = msgs.slice(-10);
    var turns = [];
    for (var i = 0; i < recent.length; i++) {
      var m = recent[i];
      var txt = String((m && m.content) || '').trim();
      if (!txt) continue;
      // Map genuine speakers: human user -> 'user', AI speaker -> 'model'
      var geminiRole = m.role === 'user' ? 'user' : 'model';
      if (turns.length === 0 && geminiRole === 'model') {
        turns.push({ role: 'user', parts: [{ text: '（開始模擬通話）' }] });
      }
      if (turns.length > 0 && turns[turns.length - 1].role === geminiRole) {
        turns[turns.length - 1].parts[0].text += '\n' + txt;
      } else {
        turns.push({ role: geminiRole, parts: [{ text: txt }] });
      }
    }

    if (turns.length === 0) {
      return {
        clientContent: {
          turns: [{
            role: 'user',
            parts: [{ text: '（開始模擬通話）' }]
          }],
          turnComplete: true
        }
      };
    }

    var lastIsUser = msgs[msgs.length - 1].role === 'user';
    return {
      clientContent: {
        turns: turns,
        turnComplete: lastIsUser
      }
    };
  }

  function isSupported() {
    var AIEngine = getNS().AIEngine;
    if (typeof global.WebSocket === 'undefined') return false;
    if (!AIEngine || !AIEngine.isAIActive || !AIEngine.getSettings) return false;
    var settings = AIEngine.getSettings();
    return AIEngine.isAIActive() && (settings.provider === 'gemini' || settings.provider === 'qwen') && settings.apiKey.length > 5;
  }

  function createLiveSession() {
    var ws = null;
    var captureCtx = null;
    var captureSource = null;
    var processor = null;
    var sinkGain = null;
    var playbackCtx = null;
    var playbackAnalyser = null;
    var playbackFreqBuf = null;
    var playbackTimeBuf = null;
    var playbackPeakRms = 0.14;
    var outputMeterRaf = 0;
    var scheduledSources = [];
    var nextPlayTime = 0;

    var active = false;
    var activeProvider = 'gemini';
    var qwenAudioAppendType = 'session.input_audio.append';
    var qwenSetupTimer = null;
    var qwenConnectTimer = null;
    var lastEmittedState = '';
    var lastEmittedModel = '';
    var audibleUntilCtxTime = 0;
    var audibleHangoverUntil = 0;
    var manualStop = false;
    var setupDone = false;
    var muted = false;
    var modelIdx = 0;
    var currentModel = '';
    var currentVoice = '';
    var resumptionHandle = '';
    var isResumedConnection = false;
    var reconnectAttempts = 0;
    var reconnectTimer = null;
    var minimalSetup = false;
    var curUserText = '';
    var curClientText = '';
    var opts = {};

    function emitState(st, extra) {
      var modelVal = extra || '';
      if (st === lastEmittedState && modelVal === lastEmittedModel) return;
      lastEmittedState = st;
      lastEmittedModel = modelVal;
      if (opts.onStateChange) opts.onStateChange(st, modelVal);
    }

    function stopOutputMeter() {
      if (outputMeterRaf && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(outputMeterRaf); } catch (e) { /* ignore */ }
        outputMeterRaf = 0;
      }
      playbackPeakRms = 0.14;
      if (opts.onOutputLevel) opts.onOutputLevel(0, 0);
    }

    function startOutputMeter() {
      if (outputMeterRaf || !playbackAnalyser || !playbackFreqBuf || !playbackTimeBuf || typeof requestAnimationFrame !== 'function') return;
      function tick() {
        if (!active || manualStop || scheduledSources.length === 0 || !playbackAnalyser) {
          stopOutputMeter();
          return;
        }
        if (activeProvider === 'qwen' && playbackCtx && playbackCtx.currentTime > audibleUntilCtxTime + 0.25 && playbackCtx.currentTime > audibleHangoverUntil) {
          stopOutputMeter();
          emitState('listening');
          return;
        }
        playbackAnalyser.getByteTimeDomainData(playbackTimeBuf);
        var sumSq = 0;
        for (var i = 0; i < playbackTimeBuf.length; i++) {
          var s = (playbackTimeBuf[i] - 128) / 128;
          sumSq += s * s;
        }
        var rms = Math.sqrt(sumSq / playbackTimeBuf.length);
        if (rms > playbackPeakRms) playbackPeakRms = rms;
        else playbackPeakRms = Math.max(0.11, playbackPeakRms * 0.992);
        var gated = Math.max(0, rms - 0.012);
        var energy = gated <= 0 ? 0 : Math.max(0, Math.min(1, gated / (playbackPeakRms * 0.78)));
        energy = Math.pow(energy, 0.78);

        playbackAnalyser.getByteFrequencyData(playbackFreqBuf);
        var lowSum = 0;
        var highSum = 0;
        for (var lo = 2; lo < Math.min(12, playbackFreqBuf.length); lo++) lowSum += playbackFreqBuf[lo];
        for (var hi = 12; hi < Math.min(34, playbackFreqBuf.length); hi++) highSum += playbackFreqBuf[hi];
        var lowAvg = lowSum / 10;
        var highAvg = highSum / 22;
        var spread = Math.max(-1, Math.min(1, ((highAvg - lowAvg * 0.72) / (lowAvg + highAvg + 18)) * 2.2));

        if (opts.onOutputLevel) opts.onOutputLevel(energy, spread);
        outputMeterRaf = requestAnimationFrame(tick);
      }
      outputMeterRaf = requestAnimationFrame(tick);
    }

    function flushPlayback() {
      stopOutputMeter();
      var list = scheduledSources.slice();
      scheduledSources = [];
      for (var i = 0; i < list.length; i++) {
        try {
          list[i].onended = null;
          list[i].stop();
          list[i].disconnect();
        } catch (e) { /* ignore */ }
      }
      nextPlayTime = 0;
      audibleUntilCtxTime = 0;
      audibleHangoverUntil = 0;
    }

    function ensurePlaybackContext() {
      var AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!playbackCtx) {
        playbackCtx = new AudioCtx();
        try {
          playbackAnalyser = playbackCtx.createAnalyser();
          playbackAnalyser.fftSize = 256;
          playbackAnalyser.smoothingTimeConstant = 0.35;
          playbackFreqBuf = new Uint8Array(playbackAnalyser.frequencyBinCount);
          playbackTimeBuf = new Uint8Array(playbackAnalyser.fftSize);
        } catch (e) {
          playbackAnalyser = null;
          playbackFreqBuf = null;
          playbackTimeBuf = null;
        }
      }
      if (playbackCtx.state === 'suspended' && playbackCtx.resume) {
        playbackCtx.resume().catch(function () {});
      }
      return playbackCtx;
    }

    function schedulePcmChunk(base64Data, sampleRate) {
      var ctx = ensurePlaybackContext();
      if (!ctx || !base64Data) return;
      var floatSamples = pcm16Base64ToFloat32(base64Data);
      if (floatSamples.length === 0) return;
      var sr = Number(sampleRate) || 24000;
      var now = ctx.currentTime;
      var isAudible = true;

      if (activeProvider === 'qwen') {
        var energy = measurePcmEnergy(floatSamples);
        isAudible = energy.rms >= 0.008 || energy.peak >= 0.025;
        if (isAudible) {
          audibleHangoverUntil = Math.max(audibleHangoverUntil, now + 0.45);
        } else if (now > audibleHangoverUntil) {
          if (lastEmittedState === 'speaking' && now > audibleUntilCtxTime + 0.15) {
            stopOutputMeter();
            emitState('listening');
          }
          return;
        }
      }

      var buffer = ctx.createBuffer(1, floatSamples.length, sr);
      buffer.getChannelData(0).set(floatSamples);

      var src = ctx.createBufferSource();
      src.buffer = buffer;
      // Parallel routing: direct to speakers ALWAYS, analyser taps passively
      src.connect(ctx.destination);
      if (playbackAnalyser) {
        try { src.connect(playbackAnalyser); } catch (e) { /* non-fatal */ }
      }
      if (ctx.state === 'suspended' && ctx.resume) {
        ctx.resume().catch(function () {});
      }

      var startAt = nextPlayTime > now + 0.01 ? nextPlayTime : now + 0.025;
      nextPlayTime = startAt + buffer.duration;
      scheduledSources.push(src);

      src.onended = function () {
        var idx = scheduledSources.indexOf(src);
        if (idx !== -1) scheduledSources.splice(idx, 1);
        if (scheduledSources.length === 0 && active && !manualStop) {
          stopOutputMeter();
          emitState('listening');
        }
      };

      try {
        src.start(startAt);
        if (activeProvider !== 'qwen' || isAudible) {
          audibleUntilCtxTime = Math.max(audibleUntilCtxTime, startAt + buffer.duration);
          startOutputMeter();
          emitState('speaking');
        }
      } catch (e) { /* ignore */ }
    }

    function teardownCapture() {
      if (processor) {
        try {
          processor.onaudioprocess = null;
          processor.disconnect();
        } catch (e) { /* ignore */ }
        processor = null;
      }
      if (captureSource) {
        try { captureSource.disconnect(); } catch (e) { /* ignore */ }
        captureSource = null;
      }
      if (sinkGain) {
        try { sinkGain.disconnect(); } catch (e) { /* ignore */ }
        sinkGain = null;
      }
      if (captureCtx) {
        try { captureCtx.close(); } catch (e) { /* ignore */ }
        captureCtx = null;
      }
      var VoiceEngine = getNS().VoiceEngine;
      if (VoiceEngine && VoiceEngine.setStreamEnabled) {
        VoiceEngine.setStreamEnabled(false);
      }
    }

    function teardownAll() {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (qwenSetupTimer) {
        clearTimeout(qwenSetupTimer);
        qwenSetupTimer = null;
      }
      if (qwenConnectTimer) {
        clearTimeout(qwenConnectTimer);
        qwenConnectTimer = null;
      }
      flushPlayback();
      teardownCapture();
      playbackAnalyser = null;
      playbackFreqBuf = null;
      playbackTimeBuf = null;
      if (playbackCtx) {
        try { playbackCtx.close(); } catch (e) { /* ignore */ }
        playbackCtx = null;
      }
      if (ws) {
        var sock = ws;
        ws = null;
        try {
          sock.onopen = null;
          sock.onmessage = null;
          sock.onerror = null;
          sock.onclose = null;
          if (sock.readyState === 0 || sock.readyState === 1) sock.close();
        } catch (e) { /* ignore */ }
      }
      active = false;
      setupDone = false;
      currentVoice = '';
      lastEmittedState = '';
      lastEmittedModel = '';
    }

    function startMicStreaming(mediaStream) {
      var AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx || !mediaStream) return;

      // CRITICAL: Re-enable audio tracks on every start/reconnect so we never stream silence!
      var VoiceEngine = getNS().VoiceEngine;
      if (VoiceEngine && VoiceEngine.setStreamEnabled) {
        VoiceEngine.setStreamEnabled(true);
      } else if (mediaStream.getAudioTracks) {
        var tracks = mediaStream.getAudioTracks();
        for (var ti = 0; ti < tracks.length; ti++) tracks[ti].enabled = true;
      }

      try {
        captureCtx = new AudioCtx({ sampleRate: 16000 });
      } catch (e) {
        captureCtx = new AudioCtx();
      }
      if (captureCtx.state === 'suspended' && captureCtx.resume) {
        captureCtx.resume().catch(function () {});
      }

      captureSource = captureCtx.createMediaStreamSource(mediaStream);
      var bufSize = 4096;
      processor = captureCtx.createScriptProcessor(bufSize, 1, 1);
      sinkGain = captureCtx.createGain();
      sinkGain.gain.value = 0;

      var inputSr = captureCtx.sampleRate || 48000;
      processor.onaudioprocess = function (ev) {
        if (!active || !setupDone || !ws || ws.readyState !== 1) return;
        if (captureCtx && captureCtx.state === 'suspended' && captureCtx.resume) {
          captureCtx.resume().catch(function () {});
        }
        var inputData = ev.inputBuffer.getChannelData(0);

        // Compute RMS level (0..100) for waveform meter
        var sumSq = 0;
        for (var i = 0; i < inputData.length; i++) {
          sumSq += inputData[i] * inputData[i];
        }
        var rms = Math.sqrt(sumSq / (inputData.length || 1));
        var level = muted ? 0 : Math.max(0, Math.min(100, Math.round(rms * 420)));
        if (opts.onLevel) opts.onLevel(level);

        if (muted) return;
        // Backpressure guard so momentary network hiccups during long speeches never backlog audio
        if (ws.bufferedAmount > 256 * 1024) return;
        var pcm16 = downsampleTo16kPcm16(inputData, inputSr);
        if (pcm16.length === 0) return;
        var b64 = int16ToBase64(pcm16);
        try {
          if (activeProvider === 'qwen') {
            ws.send(JSON.stringify({
              type: qwenAudioAppendType,
              audio: b64
            }));
          } else {
            ws.send(JSON.stringify({
              realtimeInput: {
                audio: {
                  mimeType: 'audio/pcm;rate=16000',
                  data: b64
                }
              }
            }));
          }
        } catch (e) { /* ignore send errors during close */ }
      };

      captureSource.connect(processor);
      processor.connect(sinkGain);
      sinkGain.connect(captureCtx.destination);
    }

    function sendInitialContextHandoff() {
      if (!ws || ws.readyState !== 1) return;
      var payload = buildHandoffPayload(opts.session);
      ws.send(JSON.stringify(payload));
    }

    function finalizePendingUser() {
      if (curUserText.trim()) {
        var txt = curUserText.trim();
        curUserText = '';
        if (opts.onUserTranscript) opts.onUserTranscript(txt, true);
      }
    }

    function finalizePendingClient() {
      if (curClientText.trim()) {
        var txt = curClientText.trim();
        curClientText = '';
        if (opts.onClientTranscript) opts.onClientTranscript(txt, true);
      }
    }

    function handleMessageText(rawText) {
      if (!active || manualStop) return;
      var data;
      try {
        data = JSON.parse(rawText);
      } catch (e) {
        return;
      }

      if (data.setupComplete !== undefined) {
        setupDone = true;
        reconnectAttempts = 0;
        emitState('listening', currentModel);
        if (opts._mediaStream) {
          startMicStreaming(opts._mediaStream);
        }
        if (!isResumedConnection) {
          sendInitialContextHandoff();
        }
        isResumedConnection = false;
        return;
      }

      if (data.sessionResumptionUpdate) {
        var u = data.sessionResumptionUpdate;
        if (u.resumable && u.newHandle) {
          resumptionHandle = String(u.newHandle);
        }
      }

      if (data.goAway && !manualStop && ws) {
        try { ws.close(); } catch (e) { /* ignore */ }
        return;
      }

      var sc = data.serverContent;
      if (!sc) return;

      if (sc.interrupted) {
        flushPlayback();
        finalizePendingClient();
        emitState('listening');
      }

      if (sc.inputTranscription && sc.inputTranscription.text) {
        var cleanIn = sanitizeLiveTranscript(sc.inputTranscription.text);
        if (cleanIn) {
          curUserText = sanitizeLiveTranscript(curUserText + cleanIn);
          if (opts.onUserTranscript) opts.onUserTranscript(curUserText, false);
        }
      }

      if (sc.outputTranscription && sc.outputTranscription.text) {
        var cleanOut = sanitizeLiveTranscript(sc.outputTranscription.text);
        if (cleanOut) {
          finalizePendingUser();
          curClientText = sanitizeLiveTranscript(curClientText + cleanOut);
          if (opts.onClientTranscript) opts.onClientTranscript(curClientText, false);
        }
      }

      if (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) {
        var parts = sc.modelTurn.parts;
        for (var i = 0; i < parts.length; i++) {
          var part = parts[i];
          if (part && part.inlineData && part.inlineData.data) {
            var mime = String(part.inlineData.mimeType || 'audio/pcm');
            if (/^audio\/(pcm|L16)/i.test(mime)) {
              finalizePendingUser();
              var rateMatch = mime.match(/rate=(\d+)/i);
              var sr = rateMatch ? Number(rateMatch[1]) : 24000;
              schedulePcmChunk(part.inlineData.data, sr);
            }
          }
        }
      }

      if (sc.turnComplete) {
        finalizePendingUser();
        finalizePendingClient();
        if (opts.onTurnComplete) opts.onTurnComplete();
        if (scheduledSources.length === 0) {
          emitState('listening');
        }
      }
    }

    function connectCandidate(apiKey, mediaStream) {
      if (manualStop) return;
      currentModel = LIVE_MODELS[modelIdx];
      setupDone = false;
      curUserText = '';
      curClientText = '';
      opts._mediaStream = mediaStream;

      var url = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' + encodeURIComponent(apiKey);
      try {
        ws = new global.WebSocket(url);
      } catch (e) {
        teardownAll();
        if (opts.onError) opts.onError('WebSocket 連線建立失敗：' + String((e && e.message) || e));
        return;
      }

      ws.onopen = function () {
        if (manualStop || !ws) return;
        try {
          var setupMsg = buildSetupPayload(opts.session, {
            model: currentModel,
            uiLang: opts.uiLang,
            voicePref: opts.voicePref,
            gender: opts.gender,
            resumptionHandle: resumptionHandle,
            minimalSetup: minimalSetup
          });
          ws.send(JSON.stringify(setupMsg));
        } catch (e) {
          if (opts.onError) opts.onError('Live 初始化失敗：' + String((e && e.message) || e));
        }
      };

      ws.onmessage = function (ev) {
        if (!ev || ev.data === undefined || ev.data === null) return;
        if (typeof global.Blob !== 'undefined' && ev.data instanceof global.Blob) {
          ev.data.text().then(handleMessageText).catch(function () {});
        } else if (typeof ArrayBuffer !== 'undefined' && ev.data instanceof ArrayBuffer) {
          if (typeof TextDecoder !== 'undefined') {
            handleMessageText(new TextDecoder().decode(ev.data));
          }
        } else {
          handleMessageText(String(ev.data));
        }
      };

      ws.onerror = function () {
        // Defer error decision to onclose so model fallback runs cleanly
      };

      ws.onclose = function (ev) {
        var code = ev && ev.code ? ev.code : 0;
        var reason = ev && ev.reason ? String(ev.reason) : '';
        ws = null;

        if (!setupDone && !manualStop) {
          if (!minimalSetup) {
            minimalSetup = true;
            connectCandidate(apiKey, mediaStream);
            return;
          }
          if (modelIdx + 1 < LIVE_MODELS.length) {
            minimalSetup = false;
            resumptionHandle = '';
            modelIdx += 1;
            connectCandidate(apiKey, mediaStream);
            return;
          }
        }

        if (setupDone && !manualStop && reconnectAttempts < 5) {
          reconnectAttempts += 1;
          var delayMs = Math.min(2500, 450 * reconnectAttempts);
          isResumedConnection = Boolean(resumptionHandle);
          finalizePendingUser();
          finalizePendingClient();
          teardownCapture();
          flushPlayback();
          emitState('connecting', currentModel);
          reconnectTimer = setTimeout(function () {
            reconnectTimer = null;
            if (!manualStop) connectCandidate(apiKey, mediaStream);
          }, delayMs);
          return;
        }

        var wasManual = manualStop;
        finalizePendingUser();
        finalizePendingClient();
        teardownAll();

        if (!wasManual) {
          emitState('disconnected', currentModel);
          if (opts.onError) {
            opts.onError('即時通話連線中斷（' + code + (reason ? '：' + reason.slice(0, 80) : '') + '）');
          }
        }
        if (opts.onClose) opts.onClose(code, reason);
      };
    }

    function connectQwenRelay(settings, mediaStream) {
      if (!active || manualStop) return;
      var VoiceEngine = getNS().VoiceEngine;
      var resolveCaps = function () {
        var customProxy = String(settings.qwenWsProxyUrl || '').trim();
        if (customProxy) return Promise.resolve({});
        var caps = VoiceEngine && VoiceEngine.getCapabilities ? VoiceEngine.getCapabilities() : {};
        if (caps && caps.qwenProxyReady && caps.qwenProxyPort) {
          return Promise.resolve(caps);
        }
        if (VoiceEngine && VoiceEngine.detectLocalServer) {
          return VoiceEngine.detectLocalServer(true).then(function (c2) {
            return c2 || caps || {};
          }).catch(function () {
            return caps || {};
          });
        }
        return Promise.resolve(caps || {});
      };

      resolveCaps().then(function (caps) {
        if (!active || manualStop) return;
        var relayCandidates = getQwenRelayCandidates(settings, caps);
        var targetWsUrl = buildQwenLiveWsUrl(settings);
        var isNativeLive = targetWsUrl.indexOf('/api-ws/v1/live') !== -1;
        qwenAudioAppendType = getQwenAudioAppendType(targetWsUrl);
        currentModel = settings.qwenLiveModel || 'qwen-audio-4-live';
        emitState('connecting', currentModel);

        function tryRelayCandidate(idx) {
          if (!active || manualStop) return;
          if (idx >= relayCandidates.length) {
            teardownAll();
            emitState('disconnected');
            var loc = global.location;
            var host = loc ? String(loc.hostname || '').toLowerCase() : '';
            var isRemoteHttps = Boolean(loc && loc.protocol === 'https:' && host !== 'localhost' && host !== '127.0.0.1');
            if (opts.onError) {
              opts.onError(
                isRemoteHttps
                  ? '未能連上本機 Qwen 中繼（目前在線上 HTTPS 頁面）。若在本機電腦使用，請確認已啟動「啟動練習.command」或改開 http://localhost:8765/index.html；若在手機或異地使用，請於 AI 設定填入 wss:// 自訂中繼網址（或改用 Gemini 即時通話）。'
                  : '瀏覽器無法直接附加阿里雲 Authorization 標頭；請在電腦啟動「啟動練習.command」（內建本地中繼），或於 AI 設定填入自訂 WebSocket 中繼網址。'
              );
            }
            if (opts.onClose) opts.onClose(0, 'qwen-proxy-missing');
            return;
          }

          var relayUrl = relayCandidates[idx];
          var qwenSessionSent = false;
          var qwenMinimalRetried = false;
          var qwenOpenerSent = false;
          var lastQwenOutStartMs = -1;
          var lastQwenInStartMs = -1;
          var candidateOpened = false;
          var candidateFailed = false;
          var sock = null;

          function advanceCandidate() {
            if (candidateOpened || candidateFailed || manualStop || !active) return;
            candidateFailed = true;
            if (qwenConnectTimer) {
              clearTimeout(qwenConnectTimer);
              qwenConnectTimer = null;
            }
            if (sock) {
              try {
                sock.onopen = null;
                sock.onmessage = null;
                sock.onerror = null;
                sock.onclose = null;
                if (sock.readyState === 0 || sock.readyState === 1) sock.close();
              } catch (e) { /* ignore */ }
            }
            if (ws === sock) ws = null;
            tryRelayCandidate(idx + 1);
          }

          function sendQwenSessionUpdate() {
            if (qwenSetupTimer) {
              clearTimeout(qwenSetupTimer);
              qwenSetupTimer = null;
            }
            if (!active || manualStop || !ws || ws.readyState !== 1 || qwenSessionSent) return;
            qwenSessionSent = true;
            var sessPayload = buildQwenSessionUpdatePayload(opts.session, {
              model: currentModel,
              isNativeLive: isNativeLive,
              qwenVoice: settings.qwenVoice,
              gender: opts.gender,
              uiLang: opts.uiLang,
              useSmartTurn: true
            });
            currentVoice = (sessPayload && sessPayload.session && sessPayload.session.voice) || '';
            try { ws.send(JSON.stringify(sessPayload)); } catch (e) { /* ignore */ }
          }

          try {
            sock = new global.WebSocket(relayUrl);
            ws = sock;
          } catch (e) {
            advanceCandidate();
            return;
          }

          if (qwenConnectTimer) clearTimeout(qwenConnectTimer);
          qwenConnectTimer = setTimeout(function () {
            qwenConnectTimer = null;
            if (!candidateOpened) advanceCandidate();
          }, 2500);

          sock.onopen = function () {
            if (candidateFailed || !active || manualStop) return;
            candidateOpened = true;
            if (qwenConnectTimer) {
              clearTimeout(qwenConnectTimer);
              qwenConnectTimer = null;
            }
            try {
              sock.send(JSON.stringify({
                type: 'proxy.connect',
                url: targetWsUrl,
                apiKey: settings.apiKey
              }));
            } catch (err) {
              if (opts.onError) opts.onError('Qwen 中繼握手失敗：' + (err.message || err));
            }
          };

          sock.onmessage = function (ev) {
            if (candidateFailed || !active || manualStop) return;
            var txt = typeof ev.data === 'string' ? ev.data : '';
            if (!txt) return;
            var data;
            try { data = JSON.parse(txt); } catch (e) { return; }
            var evType = String(data.type || '');
            if (evType === 'proxy.connected') {
              if (qwenSetupTimer) clearTimeout(qwenSetupTimer);
              qwenSetupTimer = setTimeout(function () {
                qwenSetupTimer = null;
                if (!qwenSessionSent) sendQwenSessionUpdate();
              }, 1200);
              return;
            }
            if (evType === 'proxy.error' || evType === 'error') {
              var msg = String(data.message || (data.error && data.error.message) || 'Qwen Live 連線錯誤');
              if (/session\.item\.create/i.test(msg)) {
                return;
              }
              if (/Unsupported value 'input_audio_buffer\.append'/i.test(msg)) {
                qwenAudioAppendType = 'session.input_audio.append';
                return;
              }
              if (/Unsupported value 'session\.input_audio\.append'/i.test(msg)) {
                qwenAudioAppendType = 'input_audio_buffer.append';
                return;
              }
              if (!setupDone && !qwenMinimalRetried && /InvalidParameter|request parameter is invalid/i.test(msg)) {
                qwenMinimalRetried = true;
                var retryVoice = resolveQwenVoice(settings.qwenVoice, opts.gender, opts.session && opts.session.config ? opts.session.config.clientName : '');
                currentVoice = retryVoice;
                try {
                  sock.send(JSON.stringify({
                    type: 'session.update',
                    event_id: 'setup_min_' + Date.now(),
                    session: {
                      modalities: ['text', 'audio'],
                      voice: retryVoice,
                      instructions: buildLiveSystemPrompt(opts.session, opts.uiLang)
                    }
                  }));
                } catch (e) { /* ignore */ }
                return;
              }
              if (opts.onError) opts.onError('Qwen Audio 4 Live 錯誤：' + msg.slice(0, 140));
              return;
            }
            if (evType === 'session.created') {
              if (qwenSetupTimer) {
                clearTimeout(qwenSetupTimer);
                qwenSetupTimer = null;
              }
              if (!qwenSessionSent) sendQwenSessionUpdate();
              return;
            }
            if (evType === 'session.updated') {
              if (data.session && data.session.voice) {
                currentVoice = String(data.session.voice);
              }
              if (!setupDone) {
                setupDone = true;
                emitState('listening', currentModel);
                if (mediaStream) startMicStreaming(mediaStream);
                if (isNativeLive && !qwenOpenerSent) {
                  qwenOpenerSent = true;
                  try {
                    sock.send(JSON.stringify(buildQwenOpenerItemPayload(opts.session)));
                  } catch (e) { /* ignore */ }
                }
              }
              return;
            }
            if (evType === 'input_audio_buffer.speech_started' || evType === 'session.input_audio.speech_started' || evType === 'session.interrupted') {
              flushPlayback();
              finalizePendingClient();
              emitState('listening');
              return;
            }
            if (evType === 'session.output_audio.delta' || evType === 'response.audio.delta' || evType === 'response.output_audio.delta') {
              var b64Audio = data.delta || data.audio || '';
              if (b64Audio) schedulePcmChunk(b64Audio, 24000);
              return;
            }
            if (evType === 'session.input_transcript.delta') {
              var inDelta = sanitizeLiveTranscript(data.delta || data.transcript || data.text || '');
              if (inDelta) {
                if (data.start_ms !== undefined && lastQwenInStartMs !== -1 && data.start_ms !== lastQwenInStartMs) {
                  finalizePendingUser();
                }
                if (curClientText.trim()) finalizePendingClient();
                if (data.start_ms !== undefined) lastQwenInStartMs = data.start_ms;
                curUserText = sanitizeLiveTranscript(curUserText + inDelta);
                if (opts.onUserTranscript) opts.onUserTranscript(curUserText, false);
              }
              return;
            }
            if (evType === 'conversation.item.input_audio_transcription.completed' || evType === 'session.input_transcript.completed') {
              var fullIn = sanitizeLiveTranscript(data.transcript || data.text || '');
              if (fullIn) {
                curUserText = fullIn;
                finalizePendingUser();
              }
              return;
            }
            if (
              evType === 'session.output_transcript.delta' ||
              evType === 'response.audio_transcript.delta' ||
              evType === 'response.output_audio_transcript.delta' ||
              evType === 'response.text.delta'
            ) {
              var outDelta = sanitizeLiveTranscript(data.delta || data.text || '');
              if (outDelta) {
                finalizePendingUser();
                if (data.start_ms !== undefined && lastQwenOutStartMs !== -1 && data.start_ms !== lastQwenOutStartMs) {
                  finalizePendingClient();
                }
                if (data.start_ms !== undefined) lastQwenOutStartMs = data.start_ms;
                curClientText = sanitizeLiveTranscript(curClientText + outDelta);
                if (opts.onClientTranscript) opts.onClientTranscript(curClientText, false);
              }
              return;
            }
            if (evType === 'session.output_transcript.done' || evType === 'response.done' || evType === 'session.output_audio.done' || evType === 'session.response.done') {
              finalizePendingUser();
              finalizePendingClient();
              if (scheduledSources.length === 0) emitState('listening');
            }
          };

          sock.onerror = function () {
            if (candidateFailed || !active || manualStop) return;
            if (!candidateOpened) {
              advanceCandidate();
              return;
            }
            if (opts.onError) opts.onError('Qwen Audio 4 Live WebSocket 連線失敗，請檢查 API Key、區域端點或本地中繼。');
          };

          sock.onclose = function (ev) {
            if (candidateFailed) return;
            if (!candidateOpened && !manualStop) {
              advanceCandidate();
              return;
            }
            var wasManual = manualStop;
            finalizePendingUser();
            finalizePendingClient();
            teardownAll();
            if (!wasManual) {
              emitState('disconnected', currentModel);
              if (opts.onError) opts.onError('Qwen Live 通話已中斷（' + ((ev && ev.code) || 0) + '）');
            }
            if (opts.onClose) opts.onClose((ev && ev.code) || 0, (ev && ev.reason) || '');
          };
        }

        tryRelayCandidate(0);
      });
    }

    return {
      start: function (options) {
        opts = Object.assign({}, options || {});
        var AIEngine = getNS().AIEngine;
        var VoiceEngine = getNS().VoiceEngine;
        var settings = (AIEngine && AIEngine.getSettings) ? AIEngine.getSettings() : { provider: 'offline', apiKey: '' };
        if (!AIEngine || !AIEngine.isAIActive || !AIEngine.isAIActive() || (settings.provider !== 'gemini' && settings.provider !== 'qwen')) {
          if (opts.onError) opts.onError('no-live-key');
          return;
        }
        if (typeof global.WebSocket === 'undefined') {
          if (opts.onError) opts.onError('此瀏覽器不支援 WebSocket 即時通話');
          return;
        }

        manualStop = false;
        active = true;
        activeProvider = settings.provider;
        muted = false;
        modelIdx = 0;
        resumptionHandle = '';
        isResumedConnection = false;
        reconnectAttempts = 0;
        minimalSetup = false;
        currentVoice = '';
        lastEmittedState = '';
        lastEmittedModel = '';
        audibleUntilCtxTime = 0;
        audibleHangoverUntil = 0;

        if (VoiceEngine && VoiceEngine.stopSpeaking) VoiceEngine.stopSpeaking();
        emitState('connecting');
        ensurePlaybackContext();

        var apiKey = settings.apiKey;
        var acquire = (VoiceEngine && VoiceEngine.acquireMicStream)
          ? VoiceEngine.acquireMicStream()
          : (global.navigator && global.navigator.mediaDevices && global.navigator.mediaDevices.getUserMedia
            ? global.navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
            : Promise.reject({ name: 'unsupported' }));

        acquire
          .then(function (ms) {
            if (manualStop) {
              if (VoiceEngine && VoiceEngine.setStreamEnabled) VoiceEngine.setStreamEnabled(false);
              return;
            }
            if (activeProvider === 'qwen') {
              connectQwenRelay(settings, ms);
            } else {
              connectCandidate(apiKey, ms);
            }
          })
          .catch(function (err) {
            teardownAll();
            var code = (err && err.name) || 'not-allowed';
            if (opts.onError) opts.onError('無法取得麥克風權限（' + code + '）');
            if (opts.onClose) opts.onClose(0, code);
          });
      },
      stop: function () {
        if (manualStop && !active) return;
        manualStop = true;
        finalizePendingUser();
        finalizePendingClient();
        teardownAll();
        emitState('disconnected');
      },
      setMuted: function (m) {
        muted = Boolean(m);
        if (muted && opts.onLevel) opts.onLevel(0);
      },
      isMuted: function () {
        return muted;
      },
      isActive: function () {
        return active;
      },
      getModel: function () {
        return currentModel;
      },
      getVoice: function () {
        return currentVoice;
      }
    };
  }

  global.SalesTrainer = global.SalesTrainer || {};
  global.SalesTrainer.LiveEngine = {
    LIVE_MODELS: LIVE_MODELS,
    LIVE_VOICES: LIVE_VOICES,
    QWEN_LIVE_MODELS: QWEN_LIVE_MODELS,
    QWEN_LIVE_VOICES: QWEN_LIVE_VOICES,
    resolveVoiceName: resolveVoiceName,
    resolveQwenVoice: resolveQwenVoice,
    measurePcmEnergy: measurePcmEnergy,
    buildQwenOpenerItemPayload: buildQwenOpenerItemPayload,
    buildQwenLiveWsUrl: buildQwenLiveWsUrl,
    getQwenAudioAppendType: getQwenAudioAppendType,
    getQwenRelayCandidates: getQwenRelayCandidates,
    buildQwenSessionUpdatePayload: buildQwenSessionUpdatePayload,
    downsampleTo16kPcm16: downsampleTo16kPcm16,
    int16ToBase64: int16ToBase64,
    pcm16Base64ToFloat32: pcm16Base64ToFloat32,
    buildCustomerObjectionHints: buildCustomerObjectionHints,
    buildLiveSystemPrompt: buildLiveSystemPrompt,
    sanitizeLiveTranscript: sanitizeLiveTranscript,
    buildSetupPayload: buildSetupPayload,
    buildHandoffPayload: buildHandoffPayload,
    isSupported: isSupported,
    createLiveSession: createLiveSession
  };
})(typeof window !== 'undefined' ? window : globalThis);
