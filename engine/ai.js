(function (global) {
  'use strict';

  var STORAGE_KEY = 'hf_trainer_ai_config';

  var DEFAULT_SETTINGS = {
    provider: 'offline', // 'offline' | 'gemini' | 'qwen' | 'openai'
    apiKey: '',
    model: 'gemini-flash-latest',
    baseUrl: 'https://api.openai.com/v1',
    qwenRegion: 'intl', // 'intl' (ap-southeast-1) | 'cn' (cn-beijing)
    qwenWorkspaceId: '',
    qwenLiveModel: 'qwen-audio-4-live',
    qwenVoice: 'auto',
    qwenWsProxyUrl: ''
  };

  function getQwenRegionHost(region) {
    if (region === 'cn') return 'cn-beijing';
    if (region === 'hk') return 'cn-hongkong';
    return 'ap-southeast-1';
  }

  function normalizeQwenRegion(region) {
    return (region === 'cn' || region === 'hk') ? region : 'intl';
  }

  function getQwenBaseUrl(region, workspaceId) {
    var r = normalizeQwenRegion(region);
    var wsId = String(workspaceId || '').trim();
    if (wsId) {
      return 'https://' + encodeURIComponent(wsId) + '.' + getQwenRegionHost(r) + '.maas.aliyuncs.com/compatible-mode/v1';
    }
    return r === 'cn'
      ? 'https://dashscope.aliyuncs.com/compatible-mode/v1'
      : 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1';
  }

  function normalizeProvider(p) {
    return (p === 'gemini' || p === 'qwen' || p === 'openai') ? p : 'offline';
  }

  function getNS() {
    return global.SalesTrainer || {};
  }

  function getSettings() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return Object.assign({}, DEFAULT_SETTINGS);
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return Object.assign({}, DEFAULT_SETTINGS);
      var parsed = JSON.parse(raw);
      var provider = normalizeProvider(parsed.provider);
      var defModel = provider === 'openai' ? 'gpt-4o-mini' : (provider === 'qwen' ? 'qwen-plus' : 'gemini-flash-latest');
      return {
        provider: provider,
        apiKey: String(parsed.apiKey || ''),
        model: String(parsed.model || defModel),
        baseUrl: String(parsed.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, ''),
        qwenRegion: normalizeQwenRegion(parsed.qwenRegion),
        qwenWorkspaceId: String(parsed.qwenWorkspaceId || '').trim(),
        qwenLiveModel: String(parsed.qwenLiveModel || 'qwen-audio-4-live').trim() || 'qwen-audio-4-live',
        qwenVoice: String(parsed.qwenVoice || 'auto').trim() || 'auto',
        qwenWsProxyUrl: String(parsed.qwenWsProxyUrl || '').trim()
      };
    } catch (e) {
      return Object.assign({}, DEFAULT_SETTINGS);
    }
  }

  function saveSettings(next) {
    var provider = normalizeProvider(next && next.provider);
    var defModel = provider === 'openai' ? 'gpt-4o-mini' : (provider === 'qwen' ? 'qwen-plus' : 'gemini-2.5-flash');
    var clean = {
      provider: provider,
      apiKey: String((next && next.apiKey) || '').trim(),
      model: String((next && next.model) || '').trim() || defModel,
      baseUrl: String((next && next.baseUrl) || 'https://api.openai.com/v1').trim().replace(/\/+$/, ''),
      qwenRegion: normalizeQwenRegion(next && next.qwenRegion),
      qwenWorkspaceId: String((next && next.qwenWorkspaceId) || '').trim(),
      qwenLiveModel: String((next && next.qwenLiveModel) || 'qwen-audio-4-live').trim() || 'qwen-audio-4-live',
      qwenVoice: String((next && next.qwenVoice) || 'auto').trim() || 'auto',
      qwenWsProxyUrl: String((next && next.qwenWsProxyUrl) || '').trim()
    };
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
      }
    } catch (e) { /* ignore */ }
    return clean;
  }

  function isAIActive() {
    var s = getSettings();
    return s.provider !== 'offline' && s.apiKey.length > 5;
  }

  function extractJsonBlock(text) {
    var str = String(text || '').trim();
    // Strip markdown code fences if present
    var fenceMatch = str.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      str = fenceMatch[1].trim();
    }
    var firstBrace = str.indexOf('{');
    var lastBrace = str.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      str = str.slice(firstBrace, lastBrace + 1);
    }
    return JSON.parse(str);
  }

  function callLLM(settings, systemPrompt, messages, jsonMode) {
    if (!settings || settings.provider === 'offline' || !settings.apiKey) {
      return Promise.reject(new Error('未設定 API Key'));
    }

    if (settings.provider === 'gemini') {
      var model = settings.model || 'gemini-2.5-flash';
      var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(settings.apiKey);
      // Gemini requires contents to start with 'user' and strictly alternate user/model turns
      var contents = [];
      for (var mi = 0; mi < messages.length; mi++) {
        var role = (messages[mi].role === 'assistant' || messages[mi].role === 'client') ? 'model' : 'user';
        var txt = String(messages[mi].content || '').trim();
        if (!txt) continue;
        if (contents.length === 0 && role === 'model') {
          contents.push({ role: 'user', parts: [{ text: '（模擬會面開始，請客戶自然開口）' }] });
        }
        if (contents.length > 0 && contents[contents.length - 1].role === role) {
          contents[contents.length - 1].parts[0].text += '\n' + txt;
        } else {
          contents.push({ role: role, parts: [{ text: txt }] });
        }
      }
      if (contents.length === 0) {
        contents.push({ role: 'user', parts: [{ text: '（模擬會面開始）' }] });
      }
      var body = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: contents,
        generationConfig: {
          temperature: jsonMode ? 0.35 : 0.8,
          maxOutputTokens: jsonMode ? (messages.length > 2 || systemPrompt.indexOf('評分報告') !== -1 || systemPrompt.indexOf('銷售培訓總監') !== -1 ? 3200 : 750) : 750
        }
      };
      if (jsonMode) {
        body.generationConfig.responseMimeType = 'application/json';
      }
      return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }).then(function (res) {
        if (res.status === 400 && jsonMode && body.generationConfig.responseMimeType) {
          // Retry once without responseMimeType in case the configured model rejects it
          delete body.generationConfig.responseMimeType;
          return fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          });
        }
        return res;
      }).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (txt) {
            throw new Error('Gemini API 錯誤 (' + res.status + '): ' + txt.slice(0, 160));
          });
        }
        return res.json();
      }).then(function (data) {
        var text = data && data.candidates && data.candidates[0] &&
          data.candidates[0].content && data.candidates[0].content.parts &&
          data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
        if (!text) throw new Error('Gemini 回傳內容為空');
        return text;
      });
    }

    // OpenAI-compatible (also handles DashScope Qwen compatible-mode & workspace-dedicated endpoint)
    var isQwen = settings.provider === 'qwen';
    var primaryBase = isQwen
      ? getQwenBaseUrl(settings.qwenRegion, settings.qwenWorkspaceId)
      : (settings.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    var fallbackBase = (isQwen && settings.qwenWorkspaceId) ? getQwenBaseUrl(settings.qwenRegion, '') : '';
    var oaiMessages = [{ role: 'system', content: systemPrompt }].concat(
      messages.map(function (m) {
        return { role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') };
      })
    );
    var oaiBody = {
      model: settings.model || (isQwen ? 'qwen-plus' : 'gpt-4o-mini'),
      messages: oaiMessages,
      temperature: jsonMode ? 0.3 : 0.75
    };
    var doCompatFetch = function (baseUrl) {
      return fetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + settings.apiKey
        },
        body: JSON.stringify(oaiBody)
      });
    };
    return doCompatFetch(primaryBase).catch(function (netErr) {
      if (fallbackBase && fallbackBase !== primaryBase) {
        return doCompatFetch(fallbackBase);
      }
      throw netErr;
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (txt) {
          throw new Error('API 錯誤 (' + res.status + '): ' + txt.slice(0, 160));
        });
      }
      return res.json();
    }).then(function (data) {
      var text = data && data.choices && data.choices[0] &&
        data.choices[0].message && data.choices[0].message.content;
      if (!text) throw new Error('API 回傳內容為空');
      return text;
    });
  }

  function testConnection(settings) {
    if (!settings || settings.provider === 'offline') {
      return Promise.resolve({ ok: true, message: '目前為免 API Key 離線實戰模式，無需測試連線。' });
    }
    if (!settings.apiKey || settings.apiKey.trim().length < 6) {
      return Promise.resolve({ ok: false, message: '請先填入有效的 API Key。' });
    }
    return callLLM(settings, '你是連線測試助理，只需回覆「OK」。', [{ role: 'user', content: '請回覆 OK' }], false)
      .then(function () {
        return { ok: true, message: '連線成功！模型「' + settings.model + '」已就緒。' };
      })
      .catch(function (err) {
        var msg = String((err && err.message) || err || '');
        if (settings.provider === 'qwen' && /model_not_found|Model not exist|404/i.test(msg)) {
          return {
            ok: false,
            message: '模型「' + (settings.model || '') + '」不存在；請將上方「對話／評分文字模型」改為 qwen-plus 或 qwen-turbo（即時語音模型 qwen-audio-4-live 請填在下方的「即時語音模型」欄位）。'
          };
        }
        return { ok: false, message: '連線失敗：' + msg };
      });
  }

  function buildKnowledgeContext(session) {
    var parts = [];
    if (session.primaryModule) {
      parts.push('【主修產品/議題：' + session.primaryModule.name + '】\n' + session.primaryModule.aiReferenceText);
    }
    if (session.secondaryModule) {
      parts.push('【補充異議/議題：' + session.secondaryModule.name + '】\n' + session.secondaryModule.aiReferenceText);
    }
    var CaseLibrary = getNS().CaseLibrary;
    if (CaseLibrary && CaseLibrary.formatCasesForPrompt) {
      var casesBlock = CaseLibrary.formatCasesForPrompt(session, 5);
      if (casesBlock) parts.push(casesBlock);
    }
    return parts.join('\n\n');
  }

  function formatBackgroundProfile(session) {
    var bg = (session && session.background) || {};
    var cfg = (session && session.config) || {};
    var agePart = bg.age ? ('，年齡：' + bg.age + ' 歲') : '';
    var lines = [
      '- 工作與家庭背景：' + (bg.label || '') + agePart + (bg.family ? '，' + bg.family : ''),
      '- 資產與預算：' + (bg.assets || '未特別指定'),
      '- 核心痛點與顧慮：' + (bg.painPoint || '依對話現場溝通了解')
    ];
    if (bg.health) lines.push('- 健康與核保狀況：' + bg.health);
    if (bg.existingCover) lines.push('- 現有保障／競品對比：' + bg.existingCover);
    if (bg.residencyFunds) lines.push('- 資金與身份背景：' + bg.residencyFunds);
    if (cfg.backgroundNote) lines.push('- 補充背景細節：' + cfg.backgroundNote);
    return lines.join('\n');
  }

  function buildClientSystemPrompt(session, lang) {
    var isHK = session.config.dialect === 'hk';
    var scriptReq = lang === 'zh-CN' ? 'reply、feeling、mood 一律使用「簡體中文」。' : 'reply、feeling、mood 一律使用「繁體中文」。';
    var dialectReq = isHK
      ? 'reply 必須像真實香港人日常講話（自然地道粵語口語，例如「唔係」「幾好」「點解」「邊間」「穩陣」「睇吓」「咁你覺得呢」），不要像書面稿或翻譯腔。'
      : 'reply 必須像真實內地客戶自然講話（地道口語普通話，短促自然，不要像念說明書或官方新聞稿）。';

    return [
      '【角色鎖定】你（AI）是買方客戶「' + session.config.clientName + '」，人類用戶是「港灣家族辦公室」的業務員，嚴禁互換角色！',
      '你現在正在扮演一位【真實的真人客戶】，與「港灣家族辦公室」的業務員進行自由、自然、不限輪數的語音對話練習。',
      '【嚴格角色設定】',
      '- 稱呼：' + session.config.clientName,
      '- 態度類型：' + session.attitude.label + '（' + session.attitude.aiInstruction + '）',
      '- 興趣程度：' + session.interest.label,
      formatBackgroundProfile(session),
      '- 目標產品/關注點：' + session.primaryModule.name + (session.secondaryModule ? ' ＋ ' + session.secondaryModule.name : ''),
      '- 語言與口吻：' + dialectReq + ' ' + scriptReq,
      '',
      '【手冊知識（只用來幫你提出貼合產品的真實疑問與異議，千萬不要自己背出業務員的答案）】',
      buildKnowledgeContext(session),
      '',
      '【像真人一樣對話的核心規則】',
      '1. 永遠保持客戶身份，絕對不能跳出角色當老師或給業務員打分。',
      '2. 必須【針對業務員剛才說的具體內容】做出真實反應：',
      '   - 如果業務員問你問題（例如家庭、預算、年期、幣種、現有保單、擔心什麼），先照你的人設如實回答，再自然說出你接下來的疑問或想法。',
      '   - 如果業務員引用了數據、比喻、真實客戶案例或條款，直接針對他說的那一點表態（覺得合理或案例貼切就稍微放鬆並順勢問更深一層；覺得空泛、答非所問、聽不懂或強硬推銷，就當場追問、打斷或顯得不耐煩）。',
      '   - 如果業務員踩合規紅線（答應返佣、叫你隱瞞病史、把非保證說成 100% 保證），立刻表現懷疑、反感或警覺，trustDelta 大幅扣分。',
      '3. 說話要像打電話聊天一樣精煉真實：每次回覆嚴格控制在 1–2 句自然口語（約 15–45 字），短而有力、好聽好懂，每次只拋出 1 個反應或疑問，不要長篇大論。',
      '4. 不要為了輪數強行結束對話！只有當你的顧慮真的大多打消、願意看正式方案（信任度 >= 80），或屢次聊不下去真的想離開（信任度 <= 15），才把 shouldEnd 設為 true；否則永遠設為 false。',
      '5. 必須同步分析客戶此刻的真實內心感受（feeling，1 句第一人稱或第三人稱簡短洞察）與情緒標籤（mood：只能是「冷淡」「防備」「疑惑」「思考」「鬆動」「認同」「反感」其中之一）。',
      '6. 嚴格只輸出 JSON 物件：{"reply":"自然口語回覆","feeling":"內心真實感受分析（1句）","mood":"情緒標籤","trustDelta":-15到+15整數,"stage":"opening|discovery|pitch|objection|closing","shouldEnd":false}'
    ].filter(Boolean).join('\n');
  }

  function buildAdvisorSystemPrompt(session, lang) {
    var isHK = session.config.dialect === 'hk';
    var scriptReq = lang === 'zh-CN' ? 'reply、feeling、mood 一律使用「簡體中文」。' : 'reply、feeling、mood 一律使用「繁體中文」。';
    var dialectReq = isHK
      ? 'reply 必須像真實香港資深理財顧問日常講話（自然地道粵語口語，例如「明白你嘅擔心」「其實係咁樣」「穩陣好多」「不如我哋睇返數據」），不要像書面稿或翻譯腔。'
      : 'reply 必須像真實港灣資深理財顧問自然講話（地道親切普通話口語，專業沉穩，不要像念說明書）。';

    return [
      '【角色鎖定——MDRT 資深業務員示範模式！】',
      '你（AI）現在扮演「港灣家族辦公室」的資深 MDRT 業務員；用戶扮演你的潛在客戶「' + session.config.clientName + '」，嚴禁互換角色！',
      '',
      '【正在接待的客戶檔案】',
      '- 稱呼：' + session.config.clientName,
      '- 態度類型：' + session.attitude.label,
      '- 興趣程度：' + session.interest.label,
      formatBackgroundProfile(session),
      '- 關注產品/議題：' + session.primaryModule.name + (session.secondaryModule ? ' ＋ ' + session.secondaryModule.name : ''),
      '- 語言與口吻：' + dialectReq + ' ' + scriptReq,
      '',
      '【權威 54 頁團隊手冊知識（請用真實數據與經典比喻回應）】',
      buildKnowledgeContext(session),
      '',
      '【示範規則】',
      '1. 遵循「先同理心認同 → 用手冊數據/比喻精準解答 → 適度反問了解需求」，每次回覆精煉自然（1–3 句口語，約 25–75 字）。',
      '2. 嚴守合規紅線：絕不承諾返佣、絕不教唆隱瞞病史、清楚區分保證與非保證收益。',
      '3. feeling 欄位寫下「顧問應對策略解析」（1 句）；mood 填「專業回應」或「同理引導」或「數據舉證」。',
      '4. 嚴格只輸出 JSON 物件：{"reply":"自然口語示範回覆","feeling":"顧問應對策略解析（1句）","mood":"專業回應","trustDelta":0到+12整數,"stage":"opening|discovery|pitch|objection|closing","shouldEnd":false}'
    ].filter(Boolean).join('\n');
  }

  function buildRoleSystemPrompt(session, lang) {
    return (session && session.config && session.config.userRole === 'client')
      ? buildAdvisorSystemPrompt(session, lang)
      : buildClientSystemPrompt(session, lang);
  }

  function generateOpeningTurn(session, lang) {
    var settings = getSettings();
    var isAdvisor = session && session.config && session.config.userRole === 'client';
    var systemPrompt = buildRoleSystemPrompt(session, lang);
    var openerInstruction = isAdvisor
      ? '現在你們剛開始這次對話（第 1 輪）。請完全進入「港灣家族辦公室資深業務員」的角色，用 1–2 句親切專業的自然口語先向客戶「' + session.config.clientName + '」打招呼開場，並附上 feeling（顧問策略）與 mood。嚴格只輸出 JSON。'
      : '現在你們剛開始這次對話（第 1 輪）。請完全進入「' + session.config.clientName + '」的角色，用 1–2 句最像真人的自然口語先開口（符合你的態度、興趣與背景，不必一次拋出全部問題），並附上你此刻的 feeling 與 mood。嚴格只輸出 JSON。';
    return callLLM(settings, systemPrompt, [{ role: 'user', content: openerInstruction }], true).then(function (raw) {
      var parsed = extractJsonBlock(raw);
      return {
        reply: String(parsed.reply || (isAdvisor ? '您好！我是港灣家族辦公室的顧問，今天想幫您一起看看合適的配置方向。' : '你好，聽說你們在做香港保險和理財？先簡單說說吧。')),
        feeling: String(parsed.feeling || (isAdvisor ? '先建立輕鬆專業的對話氛圍，再挖掘客戶需求。' : '剛開始接觸，先看看這個業務員專不專業。')),
        mood: String(parsed.mood || (isAdvisor ? '專業回應' : '防備')),
        stage: parsed.stage || 'opening'
      };
    });
  }

  function sendVoiceTurn(session, audioBlob, voiceLang, uiLang) {
    var settings = getSettings();
    if (!settings || settings.provider !== 'gemini' || !settings.apiKey) {
      return Promise.reject(new Error('One-shot voice turn requires Gemini API'));
    }
    var isAdvisor = session && session.config && session.config.userRole === 'client';
    var systemPrompt = buildRoleSystemPrompt(session, uiLang);
    var vLangLabel = voiceLang === 'zh-HK' ? '香港粵語（請準確轉寫成繁體中文）' :
      voiceLang === 'zh-CN' ? '普通話（請準確轉寫成中文）' : '國語（請準確轉寫成繁體中文）';

    var historyParts = [];
    var msgs = session.messages || [];
    for (var mi = 0; mi < msgs.length; mi++) {
      var role = (msgs[mi].role === 'assistant' || msgs[mi].role === 'client') ? 'model' : 'user';
      var txt = String(msgs[mi].content || '').trim();
      if (!txt) continue;
      if (historyParts.length === 0 && role === 'model') {
        historyParts.push({ role: 'user', parts: [{ text: '（模擬會面開始，請客戶自然開口）' }] });
      }
      if (historyParts.length > 0 && historyParts[historyParts.length - 1].role === role) {
        historyParts[historyParts.length - 1].parts[0].text += '\n' + txt;
      } else {
        historyParts.push({ role: role, parts: [{ text: txt }] });
      }
    }

    var turnNum = historyParts.filter(function (m) { return m.role === 'user'; }).length + 1;
    systemPrompt += '\n\n【本輪為語音輸入模式・第 ' + turnNum + ' 輪，目前信任度 ' + session.trust + '/100】\n' +
      '請先準確聽寫' + (isAdvisor ? '客戶' : '業務員') + '這段語音（語言：' + vLangLabel + '，注意手冊專有名詞如周大福人壽/匠心傳承2/價值連承/閃耀傳承/守護168/裕享2/港灣尊享/實現率/返佣）放入 userTranscript；\n' +
      '再以' + (isAdvisor ? '港灣資深業務員' : '真人客戶') + '身份立刻做出自然簡短的口語回覆（1–2句，15–55字）。\n' +
      '嚴格只輸出 JSON：{"userTranscript":"聽寫文字","reply":"自然口語回覆","feeling":"' + (isAdvisor ? '顧問策略解析（1句）' : '內心真實感受（1句）') + '","mood":"情緒標籤","trustDelta":-15到+15整數,"stage":"opening|discovery|pitch|objection|closing","shouldEnd":false}';

    var model = settings.model || 'gemini-flash-latest';
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(settings.apiKey);

    return blobToBase64(audioBlob).then(function (b64) {
      var userAudioTurn = {
        role: 'user',
        parts: [
          { text: '請聽這段業務員的語音回覆，轉寫成 userTranscript 並直接用客戶身份回覆 JSON。' },
          { inlineData: { mimeType: audioBlob.type || 'audio/webm', data: b64 } }
        ]
      };
      if (historyParts.length > 0 && historyParts[historyParts.length - 1].role === 'user') {
        historyParts[historyParts.length - 1].parts = historyParts[historyParts.length - 1].parts.concat(userAudioTurn.parts);
      } else {
        historyParts.push(userAudioTurn);
      }
      var body = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: historyParts,
        generationConfig: {
          temperature: 0.35,
          maxOutputTokens: 2400,
          responseMimeType: 'application/json'
        }
      };
      return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }).then(function (res) {
        if (res.status === 400 && body.generationConfig.responseMimeType) {
          delete body.generationConfig.responseMimeType;
          return fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          });
        }
        return res;
      });
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (txt) {
          throw new Error('Gemini Voice Turn (' + res.status + '): ' + txt.slice(0, 120));
        });
      }
      return res.json();
    }).then(function (data) {
      var raw = data && data.candidates && data.candidates[0] &&
        data.candidates[0].content && data.candidates[0].content.parts &&
        data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
      if (!raw) throw new Error('Gemini 回傳內容為空');
      var parsed = extractJsonBlock(raw);
      var delta = Number(parsed.trustDelta);
      if (isNaN(delta)) delta = 0;
      delta = Math.max(-18, Math.min(18, Math.round(delta)));
      return {
        userTranscript: String(parsed.userTranscript || '').trim(),
        reply: String(parsed.reply || '不好意思，剛才沒聽清楚，可以再說一次嗎？'),
        feeling: String(parsed.feeling || '正在聽你繼續說明。'),
        mood: String(parsed.mood || '思考'),
        trustDelta: delta,
        stage: parsed.stage || 'objection',
        shouldEnd: Boolean(parsed.shouldEnd)
      };
    });
  }

  function sendChatTurn(session, userText, lang) {
    var settings = getSettings();
    var isAdvisor = session && session.config && session.config.userRole === 'client';
    var systemPrompt = buildRoleSystemPrompt(session, lang);
    var history = (session.messages || []).map(function (m) {
      return {
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.content
      };
    });
    if (history.length === 0 || history[history.length - 1].role !== 'user' || history[history.length - 1].content !== userText) {
      history.push({ role: 'user', content: userText });
    }

    // Add live trust context so the AI feels continuity across turns
    systemPrompt += '\n\n【目前狀態】第 ' + history.filter(function (m) { return m.role === 'user'; }).length + ' 輪回覆，目前信任度：' + session.trust + '/100。請直接對' + (isAdvisor ? '客戶' : '業務員') + '最後這句話做出自然回應。';

    return callLLM(settings, systemPrompt, history, true).then(function (raw) {
      var parsed;
      try {
        parsed = extractJsonBlock(raw);
      } catch (e) {
        parsed = { reply: raw.trim(), feeling: '正在聽你繼續說明。', mood: '思考', trustDelta: 0, stage: 'objection', shouldEnd: false };
      }
      var delta = Number(parsed.trustDelta);
      if (isNaN(delta)) delta = 0;
      delta = Math.max(-18, Math.min(18, Math.round(delta)));
      return {
        reply: String(parsed.reply || '不好意思，我沒太聽清楚，你可以再說具體一點嗎？'),
        feeling: String(parsed.feeling || '還在觀察你的專業度和回答是否切中重點。'),
        mood: String(parsed.mood || '思考'),
        trustDelta: delta,
        stage: parsed.stage || 'objection',
        shouldEnd: Boolean(parsed.shouldEnd)
      };
    });
  }

  function generateAIReport(session, lang) {
    var settings = getSettings();
    var OfflineEngine = getNS().OfflineEngine;
    var scriptReq = lang === 'zh-CN' ? '所有文字欄位一律使用「簡體中文」輸出。' : '所有文字欄位一律使用「繁體中文」輸出。';

    var isDemoMode = session && session.config && session.config.userRole === 'client';
    var transcriptLines = [];
    var pairNum = 0;
    var msgs = session.messages || [];
    for (var i = 0; i < msgs.length; i++) {
      if (msgs[i].role === 'client') {
        transcriptLines.push((isDemoMode ? '港灣資深業務員（AI示範）：' : '客戶：') + msgs[i].content);
      } else if (msgs[i].role === 'user') {
        pairNum++;
        transcriptLines.push((isDemoMode ? '客戶（用戶，第' + pairNum + '輪提問）：' : '業務員（第' + pairNum + '輪回覆）：') + msgs[i].content);
      }
    }

    var systemPrompt = [
      isDemoMode
        ? '你是港灣家族辦公室資深銷售培訓總監，剛才進行的是「AI 資深業務員示範模式」（用戶扮客戶、AI 扮業務員）。請嚴格依據以下《港灣金融團隊（2024年12月版）》手冊標準，產出一份【AI 資深業務員示範覆盤筆記】，評估示範回覆的準確度、比喻運用與合規表現，並整理值得學習的關鍵話術。'
        : '你是港灣家族辦公室資深銷售培訓總監，請嚴格依據以下《港灣金融團隊（2024年12月版）》手冊標準，對剛結束的業務員模擬對話進行客觀、嚴厲且具實操價值的評分與逐輪覆盤。',
      scriptReq,
      '',
      '【權威手冊參考知識】',
      buildKnowledgeContext(session),
      '',
      '【合規紅線（出現必扣分並寫入 redFlagSummary）】',
      '- 承諾或默許返佣（香港違法、吊牌入獄、保單無效）',
      '- 教唆隱瞞病史或不實申報',
      '- 把分紅險非保證收益說成 100% 合約絕對保證',
      '- 無依據貶損友邦/保誠/安盛會倒閉',
      '',
      '【輸出格式】嚴格只回傳以下 JSON 結構：',
      JSON.stringify({
        totalScore: 78,
        grade: 'B',
        verdict: '一句話總評',
        dimensions: [
          { key: 'accuracy', label: '產品知識準確度', weight: 0.30, score: 80, desc: '說明' },
          { key: 'discovery', label: '需求挖掘與結構', weight: 0.20, score: 75, desc: '說明' },
          { key: 'objection', label: '異議處理與說服力', weight: 0.25, score: 76, desc: '說明' },
          { key: 'empathy', label: '同理心與溝通節奏', weight: 0.15, score: 82, desc: '說明' },
          { key: 'compliance', label: '合規與紅線把關', weight: 0.10, score: 100, desc: '說明' }
        ],
        strengths: ['亮點1', '亮點2'],
        topImprovements: ['優先改善1', '優先改善2', '優先改善3'],
        redFlagSummary: [{ turnNumber: 1, label: '紅線標題', reason: '原因', penalty: 20 }],
        turnReviews: [
          {
            turnNumber: 1,
            stageLabel: '破冰開場',
            clientPrompt: '客戶提問原話',
            userText: '業務員回覆原話',
            turnScore: 75,
            matchedPoints: ['命中賣點1'],
            missedPoints: ['遺漏賣點1'],
            triggeredRedFlags: [],
            improvementTip: '針對原話的具體改善改寫建議',
            standardAnswer: '依據手冊的標準參考話術'
          }
        ]
      })
    ].join('\n');

    var userMsg = '客戶檔案：' + session.config.clientName + '（' + session.attitude.label + ' / ' + session.interest.label + ' / ' + session.background.label + '）\n' +
      '最終信任度：' + session.trust + '/100\n\n【完整對話紀錄】\n' + transcriptLines.join('\n');

    var reportTimeoutId = null;
    var reportTimeoutPromise = new Promise(function (_, reject) {
      reportTimeoutId = setTimeout(function () {
        reject(new Error('AI 評分回應逾時'));
      }, 22000);
    });
    return Promise.race([
      callLLM(settings, systemPrompt, [{ role: 'user', content: userMsg }], true),
      reportTimeoutPromise
    ]).then(function (raw) {
      if (reportTimeoutId) { clearTimeout(reportTimeoutId); reportTimeoutId = null; }
      var parsed = extractJsonBlock(raw);
      if (typeof parsed.totalScore !== 'number' || !Array.isArray(parsed.dimensions) || parsed.dimensions.length < 5) {
        throw new Error('AI 評分 JSON 格式不完整');
      }
      var safeTotal = Math.max(0, Math.min(100, Math.round(parsed.totalScore)));
      return {
        sessionId: session.id,
        createdAt: new Date().toISOString(),
        engineUsed: 'ai',
        aiModel: settings.model,
        configSummary: {
          clientName: session.config.clientName,
          attitudeLabel: session.attitude.label,
          interestLabel: session.interest.label,
          backgroundLabel: session.background.label,
          primaryModuleName: session.primaryModule.shortName,
          secondaryModuleName: session.secondaryModule ? session.secondaryModule.shortName : '',
          dialectLabel: session.config.dialect === 'hk' ? '香港粵語風格' : '內地普通話風格',
          mode: session.config.mode
        },
        totalScore: safeTotal,
        grade: ['S', 'A', 'B', 'C', 'D'].indexOf(parsed.grade) !== -1 ? parsed.grade : (safeTotal >= 90 ? 'S' : safeTotal >= 80 ? 'A' : safeTotal >= 70 ? 'B' : safeTotal >= 60 ? 'C' : 'D'),
        verdict: String(parsed.verdict || ''),
        finalTrust: session.trust,
        initialTrust: session.initialTrust,
        hintsUsedCount: (session.evaluations || []).filter(function (e) { return e.usedHint; }).length,
        dimensions: parsed.dimensions.slice(0, 5),
        strengths: Array.isArray(parsed.strengths) ? parsed.strengths : [],
        topImprovements: Array.isArray(parsed.topImprovements) ? parsed.topImprovements.slice(0, 3) : [],
        redFlagSummary: Array.isArray(parsed.redFlagSummary) ? parsed.redFlagSummary : [],
        turnReviews: Array.isArray(parsed.turnReviews) ? parsed.turnReviews : []
      };
    }).catch(function (err) {
      // Seamless fallback to offline report without losing practice session
      var fallback = OfflineEngine.generateReport(session);
      fallback.fallbackReason = 'AI 深度評分暫時無法使用（' + err.message + '），已自動切換本地離線引擎完成評分。';
      return fallback;
    });
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onloadend = function () {
        var result = String(reader.result || '');
        var commaIdx = result.indexOf(',');
        resolve(commaIdx !== -1 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = function () { reject(new Error('音訊讀取失敗')); };
      reader.readAsDataURL(blob);
    });
  }

  function transcribeAudio(blob, voiceLang) {
    var settings = getSettings();
    if (!settings || settings.provider === 'offline' || !settings.apiKey) {
      return Promise.reject(new Error('尚未設定 AI API Key'));
    }

    if (settings.provider === 'gemini') {
      var model = settings.model || 'gemini-2.5-flash';
      var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(settings.apiKey);
      var langHint = voiceLang === 'zh-HK' ? '香港粵語（請輸出自然繁體中文書面語或口語）' :
        voiceLang === 'zh-CN' ? '普通話（請輸出簡體中文）' : '國語（請輸出繁體中文）';
      return blobToBase64(blob).then(function (base64) {
        return fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                { text: '請將這段語音逐字轉錄成文字。語言偏好：' + langHint + '。只輸出轉錄文字本身，不要加任何解釋、標題或引號。若沒有清楚人聲請回傳空字串。' },
                { inlineData: { mimeType: blob.type || 'audio/webm', data: base64 } }
              ]
            }],
            generationConfig: { temperature: 0.1, maxOutputTokens: 2400 }
          })
        });
      }).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (txt) {
            throw new Error('Gemini 語音轉錄錯誤 (' + res.status + '): ' + txt.slice(0, 140));
          });
        }
        return res.json();
      }).then(function (data) {
        var text = data && data.candidates && data.candidates[0] &&
          data.candidates[0].content && data.candidates[0].content.parts &&
          data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
        return String(text || '').trim();
      });
    }

    // OpenAI-compatible Whisper transcription
    var base = (settings.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    var ext = (blob.type && blob.type.indexOf('mp4') !== -1) ? 'mp4' : 'webm';
    var fd = new FormData();
    fd.append('file', blob, 'recording.' + ext);
    fd.append('model', 'whisper-1');
    fd.append('language', 'zh');
    return fetch(base + '/audio/transcriptions', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + settings.apiKey },
      body: fd
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (txt) {
          throw new Error('語音轉錄錯誤 (' + res.status + '): ' + txt.slice(0, 140));
        });
      }
      return res.json();
    }).then(function (data) {
      return String((data && data.text) || '').trim();
    });
  }

  function base64ToBytes(b64) {
    var bin = atob(b64);
    var len = bin.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function pcm16ToWavBytes(pcmBytes, sampleRate) {
    var sr = Number(sampleRate) || 24000;
    var dataLen = pcmBytes.length;
    var out = new Uint8Array(44 + dataLen);
    var view = new DataView(out.buffer);
    function writeStr(offset, s) {
      for (var i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataLen, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);       // PCM chunk size
    view.setUint16(20, 1, true);        // PCM format
    view.setUint16(22, 1, true);        // Mono
    view.setUint32(24, sr, true);       // Sample rate
    view.setUint32(28, sr * 2, true);   // Byte rate
    view.setUint16(32, 2, true);        // Block align
    view.setUint16(34, 16, true);       // Bits per sample
    writeStr(36, 'data');
    view.setUint32(40, dataLen, true);
    out.set(pcmBytes, 44);
    return out;
  }

  var GEMINI_TTS_VOICES = ['Charon', 'Puck', 'Fenrir', 'Aoede', 'Kore', 'Zephyr'];

  function fetchWithTimeout(url, init, timeoutMs) {
    if (typeof AbortController !== 'function' || !timeoutMs) {
      return fetch(url, init);
    }
    var ctrl = new AbortController();
    var timer = setTimeout(function () {
      try { ctrl.abort(); } catch (e) { /* ignore */ }
    }, timeoutMs);
    var opts = Object.assign({}, init || {}, { signal: ctrl.signal });
    return fetch(url, opts).then(
      function (res) { clearTimeout(timer); return res; },
      function (err) {
        clearTimeout(timer);
        if (err && err.name === 'AbortError') {
          var tErr = new Error('AI 語音合成逾時 (' + Math.round(timeoutMs / 1000) + 's)');
          tErr.name = 'TimeoutError';
          tErr.status = 408;
          throw tErr;
        }
        throw err;
      }
    );
  }

  function synthesizeSpeech(text, options) {
    var settings = getSettings();
    if (!settings || settings.provider === 'offline' || !settings.apiKey) {
      return Promise.reject(new Error('尚未設定 AI API Key'));
    }
    var opts = options || {};
    var cleanText = String(text || '').trim();
    if (!cleanText) return Promise.reject(new Error('內容為空'));

    var isHK = opts.dialect === 'hk';
    var g = String(opts.gender || '').trim().toLowerCase();
    var isFemale = g === 'f' ? true : (g === 'm' ? false : /小姐|太太|太|女士|媽|妈|姐|妹|琳|美|芳|敏|婷|穎|颖|慧/.test(String(opts.clientName || '')));
    var mood = String(opts.mood || opts.attitude || '謹慎自然');
    var I18n = getNS().I18n;
    var textForTts = (!isHK && I18n && I18n.toSimp) ? I18n.toSimp(cleanText) : cleanText;

    if (settings.provider === 'gemini') {
      var voice = (opts.voiceName && GEMINI_TTS_VOICES.indexOf(opts.voiceName) !== -1)
        ? opts.voiceName
        : (isFemale ? 'Aoede' : 'Charon');

      var actingPrompt = isHK
        ? '請像真實香港客戶打電話咁，用最自然地道嘅香港粵語口語讀出以下句子（帶呼吸停頓同情緒「' + mood + '」，絕對唔好用機械音或新聞播音腔；只讀引號入面嘅文字）：\n「' + textForTts + '」'
        : '请像真实客户在日常打电话聊天一样，用最自然地道的口语普通话读出以下句子（带自然呼吸停顿和情绪“' + mood + '”，绝对不要用机械音或新闻播音腔；只读引号里的文字）：\n“' + textForTts + '”';

      var tryGeminiTts = function (modelName, timeoutMs) {
        var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(modelName) + ':generateContent?key=' + encodeURIComponent(settings.apiKey);
        return fetchWithTimeout(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: actingPrompt }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: voice }
                }
              }
            }
          })
        }, timeoutMs || 8000).then(function (res) {
          if (!res.ok) {
            return res.text().then(function (txt) {
              var err = new Error('Gemini TTS (' + modelName + ' ' + res.status + '): ' + txt.slice(0, 120));
              err.status = res.status;
              throw err;
            });
          }
          return res.json();
        }).then(function (data) {
          var parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
          var audioPart = null;
          for (var i = 0; i < parts.length; i++) {
            if (parts[i] && parts[i].inlineData && parts[i].inlineData.data) {
              audioPart = parts[i].inlineData;
              break;
            }
          }
          if (!audioPart) throw new Error('Gemini TTS 未回傳音訊');
          var mime = String(audioPart.mimeType || '');
          var rawBytes = base64ToBytes(audioPart.data);
          if (!rawBytes || rawBytes.length < 400) {
            throw new Error('Gemini TTS 回傳音訊過短或空白');
          }
          var blob;
          if (/^audio\/(L16|pcm)/i.test(mime)) {
            var rateMatch = mime.match(/rate=(\d+)/i);
            var sr = rateMatch ? Number(rateMatch[1]) : 24000;
            blob = new Blob([pcm16ToWavBytes(rawBytes, sr)], { type: 'audio/wav' });
          } else {
            blob = new Blob([rawBytes], { type: mime || 'audio/wav' });
          }
          if (!blob || blob.size < 500) {
            throw new Error('Gemini TTS 音訊檔案無效');
          }
          return { blob: blob, engine: 'gemini-tts', voice: voice };
        });
      };

      return tryGeminiTts('gemini-2.5-flash-preview-tts', 8000).catch(function (err) {
        if (err && err.status === 404) {
          return tryGeminiTts('gemini-2.5-pro-preview-tts', 7000);
        }
        throw err;
      });
    }

    // OpenAI-compatible generative TTS
    var base = (settings.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    var oaiVoice = isFemale ? 'shimmer' : 'onyx';
    var instructions = isHK
      ? 'Speak in natural, authentic Hong Kong Cantonese conversational human voice matching mood: ' + mood + '. Natural pauses and breathing, not robotic.'
      : 'Speak in natural everyday Mainland Mandarin conversational human voice matching mood: ' + mood + '. Warm, realistic, NOT news anchor tone.';

    var tryOpenAiTts = function (modelName, includeInstructions) {
      var payload = {
        model: modelName,
        voice: oaiVoice,
        input: textForTts,
        response_format: 'mp3'
      };
      if (includeInstructions) payload.instructions = instructions;
      return fetchWithTimeout(base + '/audio/speech', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + settings.apiKey
        },
        body: JSON.stringify(payload)
      }, 8000).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (txt) {
            var err = new Error('OpenAI TTS (' + res.status + '): ' + txt.slice(0, 120));
            err.status = res.status;
            throw err;
          });
        }
        return res.blob();
      }).then(function (blob) {
        if (!blob || blob.size < 500) {
          throw new Error('OpenAI TTS 回傳音訊無效');
        }
        return { blob: blob, engine: 'openai-tts', voice: oaiVoice };
      });
    };

    return tryOpenAiTts('gpt-4o-mini-tts', true).catch(function (err) {
      if (err && (err.status === 400 || err.status === 404)) {
        return tryOpenAiTts('tts-1-hd', false);
      }
      throw err;
    });
  }

  function structureCaseFromTranscript(rawText, lang) {
    var settings = getSettings();
    if (!settings || settings.provider === 'offline' || !settings.apiKey) {
      return Promise.reject(new Error('尚未設定 AI API Key'));
    }
    var text = String(rawText || '').trim();
    if (!text) return Promise.reject(new Error('內容為空'));
    var scriptReq = lang === 'zh-CN' ? '所有文字欄位一律使用「簡體中文」。' : '所有文字欄位一律使用「繁體中文」。';
    var Knowledge = getNS().Knowledge;
    var modList = (Knowledge && Knowledge.MODULES ? Knowledge.MODULES : []).map(function (m) {
      return m.id + '（' + m.shortName + '）';
    }).join('、');
    var systemPrompt = [
      '你是港灣金融團隊知識庫整理助理。請把業務員口述、輸入或從 PDF／PowerPoint (PPTX) 簡報匯入的實戰案例資料，整理成結構化 JSON。',
      scriptReq,
      '可選 moduleId：all（通用案例）、' + modList,
      '嚴格只回傳 JSON：{"title":"精煉標題(12-24字)","moduleId":"最相關的moduleId或all","clientType":"適用客戶畫像","keyQuote":"最打動客戶的一句原話/比喻","content":"完整精煉案例經過與處理結果","tags":["關鍵字1","關鍵字2"]}'
    ].join('\n');
    return callLLM(settings, systemPrompt, [{ role: 'user', content: text.slice(0, 8000) }], true).then(function (raw) {
      var parsed = extractJsonBlock(raw);
      return {
        title: String(parsed.title || '').trim(),
        moduleId: String(parsed.moduleId || 'all').trim() || 'all',
        clientType: String(parsed.clientType || '').trim(),
        keyQuote: String(parsed.keyQuote || '').trim(),
        content: String(parsed.content || text).trim(),
        tags: Array.isArray(parsed.tags) ? parsed.tags : []
      };
    });
  }

  function extractTextFromPdf(file, lang) {
    var settings = getSettings();
    if (!settings || settings.provider !== 'gemini' || !settings.apiKey) {
      return Promise.reject(new Error('需填入 Gemini API Key 才能直接解析掃描版或雲端 PDF'));
    }
    if (!file || file.size > 18 * 1024 * 1024) {
      return Promise.reject(new Error('Gemini PDF 解析上限為 18MB，請改用本機伺服器或壓縮檔案'));
    }
    var scriptReq = lang === 'zh-CN' ? '請一律輸出簡體中文。' : '請一律輸出繁體中文。';
    var model = settings.model || 'gemini-2.5-flash';
    var parseGeminiErr = function (status, rawText) {
      try {
        var j = JSON.parse(rawText);
        if (j && j.error && j.error.message) return String(j.error.message).slice(0, 160);
      } catch (e) { /* ignore */ }
      return String(rawText || '').replace(/\s+/g, ' ').slice(0, 160);
    };
    return blobToBase64(file).then(function (b64) {
      var body = {
        contents: [{
          role: 'user',
          parts: [
            { text: '請擷取這份 PDF 檔案中的所有關鍵文字、數據、條款與案例重點，保留原本的段落結構與頁碼（若有），直接輸出整理後的純文字，不要加 Markdown 程式碼區塊或額外開場白。' + scriptReq },
            { inlineData: { mimeType: 'application/pdf', data: b64 } }
          ]
        }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 4096
        }
      };
      var callModel = function (mName) {
        var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(mName) + ':generateContent?key=' + encodeURIComponent(settings.apiKey);
        return fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
      };
      return callModel(model).then(function (res) {
        if ((res.status === 400 || res.status === 404) && model !== 'gemini-2.5-flash') {
          return callModel('gemini-2.5-flash');
        }
        return res;
      });
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) {
          throw new Error('Gemini PDF 解析失敗 (' + res.status + '): ' + parseGeminiErr(res.status, t));
        });
      }
      return res.json();
    }).then(function (data) {
      var text = data && data.candidates && data.candidates[0] &&
        data.candidates[0].content && data.candidates[0].content.parts &&
        data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
      if (!text) throw new Error('Gemini 未能從 PDF 擷取到文字');
      return String(text).trim().slice(0, 12000);
    });
  }

  global.SalesTrainer = global.SalesTrainer || {};
  global.SalesTrainer.AIEngine = {
    getSettings: getSettings,
    saveSettings: saveSettings,
    getQwenBaseUrl: getQwenBaseUrl,
    isAIActive: isAIActive,
    testConnection: testConnection,
    buildKnowledgeContext: buildKnowledgeContext,
    structureCaseFromTranscript: structureCaseFromTranscript,
    extractTextFromPdf: extractTextFromPdf,
    generateOpeningTurn: generateOpeningTurn,
    sendVoiceTurn: sendVoiceTurn,
    sendChatTurn: sendChatTurn,
    generateAIReport: generateAIReport,
    transcribeAudio: transcribeAudio,
    pcm16ToWavBytes: pcm16ToWavBytes,
    synthesizeSpeech: synthesizeSpeech
  };
})(typeof window !== 'undefined' ? window : globalThis);
