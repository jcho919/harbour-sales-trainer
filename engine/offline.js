(function (global) {
  'use strict';

  var STAGE_ORDER = ['opening', 'discovery', 'pitch', 'objection', 'closing'];
  var STAGE_LABELS = {
    opening: '破冰開場',
    discovery: '需求挖掘',
    pitch: '方案講解',
    objection: '異議處理',
    closing: '促成收尾'
  };

  var DIMENSION_META = [
    { key: 'accuracy', label: '產品知識準確度', weight: 0.30, desc: '核心數據、條款差異與產品機制的準確度' },
    { key: 'discovery', label: '需求挖掘與結構', weight: 0.20, desc: '是否善用提問確認需求、建立選擇框架' },
    { key: 'objection', label: '異議處理與說服力', weight: 0.25, desc: '是否善用手冊比喻、數據與案例化解顧慮' },
    { key: 'empathy', label: '同理心與溝通節奏', weight: 0.15, desc: '是否先認同顧慮、語氣自然貼合客戶類型' },
    { key: 'compliance', label: '合規與紅線把關', weight: 0.10, desc: '是否遵守反返佣、如實申報與保證邊界' }
  ];

  function getNS() {
    return global.SalesTrainer || {};
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, Math.round(val)));
  }

  function KnowledgeFallbackPool(primaryMod) {
    var Knowledge = getNS().Knowledge;
    if (!Knowledge || !Knowledge.getModule) return [];
    var fallbacks = [];
    var pickIds = ['hk_overview', 'ctf_brand'];
    for (var i = 0; i < pickIds.length; i++) {
      if (primaryMod && primaryMod.id === pickIds[i]) continue;
      var mod = Knowledge.getModule(pickIds[i]);
      if (mod && mod.qaScenarios) {
        var obj = mod.qaScenarios.filter(function (s) { return s.stage === 'objection'; })[0] || mod.qaScenarios[0];
        if (obj) fallbacks.push({ moduleId: mod.id, moduleName: mod.shortName, scenario: obj });
      }
    }
    return fallbacks;
  }

  function pickScenarios(primaryMod, secondaryMod, targetCount) {
    var primaryPool = (primaryMod && primaryMod.qaScenarios) ? primaryMod.qaScenarios.slice() : [];
    var secondaryPool = (secondaryMod && secondaryMod.qaScenarios && secondaryMod.id !== (primaryMod && primaryMod.id))
      ? secondaryMod.qaScenarios.slice()
      : [];

    var combined = [];
    var rawCount = Number(targetCount);
    // When targetCount is unset or 0, include the full natural pool (no artificial 5/6/7 cap!)
    if (!rawCount || rawCount <= 0) {
      var i;
      for (i = 0; i < primaryPool.length; i++) {
        combined.push({ moduleId: primaryMod.id, moduleName: primaryMod.shortName, scenario: primaryPool[i] });
      }
      for (i = 0; i < secondaryPool.length; i++) {
        combined.push({ moduleId: secondaryMod.id, moduleName: secondaryMod.shortName, scenario: secondaryPool[i] });
      }
    } else {
      var count = Math.max(3, Math.min(16, rawCount));
      if (secondaryPool.length > 0) {
        var secCount = count >= 6 ? 2 : 1;
        var priCount = count - secCount;
        var j;
        for (j = 0; j < Math.min(priCount, primaryPool.length); j++) {
          combined.push({ moduleId: primaryMod.id, moduleName: primaryMod.shortName, scenario: primaryPool[j] });
        }
        for (j = 0; j < Math.min(secCount, secondaryPool.length); j++) {
          combined.push({ moduleId: secondaryMod.id, moduleName: secondaryMod.shortName, scenario: secondaryPool[j] });
        }
        var idx = priCount;
        while (combined.length < count && idx < primaryPool.length) {
          combined.push({ moduleId: primaryMod.id, moduleName: primaryMod.shortName, scenario: primaryPool[idx++] });
        }
      } else {
        for (var k = 0; k < Math.min(count, primaryPool.length); k++) {
          combined.push({ moduleId: primaryMod.id, moduleName: primaryMod.shortName, scenario: primaryPool[k] });
        }
        if (combined.length < count && KnowledgeFallbackPool(primaryMod)) {
          var extra = KnowledgeFallbackPool(primaryMod);
          for (var e = 0; e < extra.length && combined.length < count; e++) {
            combined.push(extra[e]);
          }
        }
      }
    }

    combined.sort(function (a, b) {
      var sa = STAGE_ORDER.indexOf(a.scenario.stage);
      var sb = STAGE_ORDER.indexOf(b.scenario.stage);
      return (sa === -1 ? 2 : sa) - (sb === -1 ? 2 : sb);
    });

    return combined;
  }

  function formatPromptWithAttitude(scenario, config, isFirstTurn) {
    var Presets = getNS().Presets;
    var attitude = Presets.findById(Presets.ATTITUDES, config.attitude);
    var isHK = config.dialect === 'hk';
    var base = isHK ? scenario.clientPromptHK : scenario.clientPromptMainland;
    if (!isFirstTurn) return base;
    var prefix = isHK ? (attitude.prefixHK || '') : (attitude.prefixMainland || '');
    return prefix + base;
  }

  function createSession(config) {
    var NS = getNS();
    var Knowledge = NS.Knowledge;
    var Presets = NS.Presets;

    var primaryMod = Knowledge.getModule(config.primaryModule);
    var secondaryMod = config.secondaryModule ? Knowledge.getModule(config.secondaryModule) : null;
    if (secondaryMod && secondaryMod.id === primaryMod.id) secondaryMod = null;

    var attitude = Presets.findById(Presets.ATTITUDES, config.attitude);
    var interest = Presets.findById(Presets.INTEREST_LEVELS, config.interest);
    var background = Presets.resolveBackground
      ? Presets.resolveBackground(config)
      : Presets.findById(Presets.BACKGROUNDS, config.background);

    var initialTrust = clamp(attitude.initialTrust + interest.trustBonus, 10, 85);
    var safeConfig = JSON.parse(JSON.stringify(config));
    safeConfig.userRole = safeConfig.userRole === 'client' ? 'client' : 'agent';
    var plan = pickScenarios(primaryMod, secondaryMod, safeConfig.turnCount || 0);

    return {
      id: 'sess_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      createdAt: new Date().toISOString(),
      config: safeConfig,
      primaryModule: primaryMod,
      secondaryModule: secondaryMod,
      attitude: attitude,
      interest: interest,
      background: background,
      plan: plan,
      currentTurnIndex: 0,
      trust: initialTrust,
      initialTrust: initialTrust,
      currentMood: safeConfig.userRole === 'client'
        ? '專業回應'
        : (attitude.id === 'proactive' ? '思考' : (attitude.id === 'cold' ? '冷淡' : '防備')),
      currentFeeling: safeConfig.userRole === 'client'
        ? '你目前扮演客戶，系統扮演港灣資深業務員示範應對。'
        : '剛開始接觸，先聽聽看這個業務員講得專不專業、有沒有站在我的角度。',
      engineMode: 'offline',
      started: false,
      conversationMode: null,
      messages: [],
      evaluations: [],
      shouldEnd: false,
      isComplete: false
    };
  }

  function getOpeningMessage(session) {
    if (!session || !session.plan || session.plan.length === 0) return '';
    if (session.config && session.config.userRole === 'client') {
      var isHK = session.config.dialect === 'hk';
      var name = session.config.clientName || (isHK ? '陳生' : '陳總');
      var topic = session.primaryModule ? session.primaryModule.shortName : '香港保險與資產配置';
      return isHK
        ? name + '你好呀！我係港灣家族辦公室嘅理財顧問。知道你今日想了解吓「' + topic + '」，你最關心或者最想搞清楚嘅係邊方面呢？'
        : name + '您好！我是港灣家族辦公室的資深顧問。聽說您最近想了解「' + topic + '」，您目前最關心或最有疑問的是哪一塊呢？';
    }
    return formatPromptWithAttitude(session.plan[0].scenario, session.config, true);
  }

  function getCurrentScenario(session) {
    if (!session || session.isComplete) return null;
    var item = session.plan[session.currentTurnIndex];
    return item ? item.scenario : null;
  }

  function countKeywordHits(normText, keywords) {
    var NS = getNS();
    var I18n = NS.I18n;
    var hitCount = 0;
    for (var i = 0; i < keywords.length; i++) {
      var kwNorm = I18n.normalizeForMatch(keywords[i]);
      if (kwNorm && normText.indexOf(kwNorm) !== -1) {
        hitCount++;
      }
    }
    return hitCount;
  }

  function hasAnyPattern(normText, patterns) {
    var NS = getNS();
    var I18n = NS.I18n;
    for (var i = 0; i < patterns.length; i++) {
      var pNorm = I18n.normalizeForMatch(patterns[i]);
      if (pNorm && normText.indexOf(pNorm) !== -1) {
        return patterns[i];
      }
    }
    return null;
  }

  function isNegatedRedFlag(normText, matchedPattern) {
    var NS = getNS();
    var normPat = NS.I18n.normalizeForMatch(matchedPattern);
    var idx = normText.indexOf(normPat);
    if (idx === -1) return false;
    var before = normText.slice(Math.max(0, idx - 6), idx);
    // Do NOT treat affirmative phrases like "没问题" ("no problem") as negating the violation!
    var cleaned = before.replace(/没问题|没关系|没事|没毛病|不用担心|不妨|不如/g, '');
    return /(绝不|不能|不可|拒绝|不会|并非|不是|不要|别|切忌|严禁|禁止|不|没)$/.test(cleaned) ||
      /(绝不能|不可以|绝不会|拒绝给你|拒绝给您|不会给你|不会给您|不能给你|不能给您|千万别|千万不要)/.test(cleaned);
  }

  function evaluateTurn(scenario, userText, config, usedHint) {
    var NS = getNS();
    var I18n = NS.I18n;
    var Knowledge = NS.Knowledge;
    var Presets = NS.Presets;

    var raw = String(userText || '').trim();
    var norm = I18n.normalizeForMatch(raw);
    var isTooShort = norm.length < 8;

    var matchedPoints = [];
    var missedPoints = [];
    var matchedWeight = 0;
    var totalWeight = 0;

    var kps = (scenario && scenario.keyPoints) ? scenario.keyPoints : [];
    for (var i = 0; i < kps.length; i++) {
      var kp = kps[i];
      totalWeight += kp.weight;
      var hits = isTooShort ? 0 : countKeywordHits(norm, kp.keywords);
      if (hits > 0) {
        matchedPoints.push(kp.label);
        matchedWeight += kp.weight;
      } else {
        missedPoints.push(kp.label);
      }
    }

    var kpRatio = totalWeight > 0 ? (matchedWeight / totalWeight) : 0;

    // Check empathy signals
    var empathyList = (scenario && scenario.empathySignals) ? scenario.empathySignals : Knowledge.DEFAULT_EMPATHY_SIGNALS;
    var empathyHits = isTooShort ? 0 : countKeywordHits(norm, empathyList);

    // Check questioning/discovery signals
    var questionList = (scenario && scenario.questioningSignals) ? scenario.questioningSignals : Knowledge.DEFAULT_QUESTIONING_SIGNALS;
    var questionHits = isTooShort ? 0 : countKeywordHits(norm, questionList);
    var hasQuestionMark = raw.indexOf('?') !== -1 || raw.indexOf('？') !== -1;

    // Check global + scenario compliance red flags
    var triggeredRedFlags = [];
    var compliancePenalty = 0;
    var allFlags = Knowledge.COMPLIANCE_RED_FLAGS.slice();
    if (scenario && Array.isArray(scenario.redFlags)) {
      allFlags = allFlags.concat(scenario.redFlags);
    }
    for (var r = 0; r < allFlags.length; r++) {
      var rf = allFlags[r];
      var hitPat = hasAnyPattern(norm, rf.patterns || []);
      if (hitPat && !isNegatedRedFlag(norm, hitPat)) {
        // Special check for rebate: if user explicitly refuses rebate in the same sentence, don't flag
        if (rf.id === 'rf_rebate' && /(违法|吊销|监狱|坐牢|无效|不能返|拒绝|不返)/.test(norm)) {
          continue;
        }
        if (rf.id === 'rf_abs_guarantee' && /(非保证|不保证|并非保证|分为保证)/.test(norm)) {
          continue;
        }
        if (rf.id === 'rf_hide_health' && /(必须如实|一定要如实|不能隐瞒|会拒赔)/.test(norm)) {
          continue;
        }
        triggeredRedFlags.push({
          label: rf.label,
          reason: rf.reason,
          penalty: rf.penalty || 20
        });
        compliancePenalty += (rf.penalty || 20);
      }
    }

    // Score each dimension (0-100)
    var lengthBonus = Math.min(18, Math.floor(norm.length / 10) * 3);
    var accuracyScore, discoveryScore, objectionScore, empathyScore, complianceScore;

    if (isTooShort) {
      accuracyScore = 8;
      discoveryScore = 10;
      objectionScore = 8;
      empathyScore = norm.length === 0 ? 0 : 18;
      complianceScore = Math.max(0, 100 - compliancePenalty);
    } else {
      accuracyScore = clamp(kpRatio * 88 + (kpRatio > 0.3 ? Math.min(12, lengthBonus * 0.6) : 0), 10, 100);
      // Discovery benefits strongly from questions & structured responses
      discoveryScore = clamp(
        (scenario.stage === 'discovery' ? kpRatio * 65 + 15 : kpRatio * 40 + 28) +
        Math.min(30, questionHits * 10 + (hasQuestionMark ? 12 : 0)) +
        (norm.length >= 35 ? 10 : 0),
        15,
        100
      );
      objectionScore = clamp(
        kpRatio * 82 +
        (scenario.stage === 'objection' ? 0 : 12) +
        (norm.length >= 45 ? 10 : norm.length >= 20 ? 5 : 0),
        10,
        100
      );
      empathyScore = clamp(
        42 +
        Math.min(38, empathyHits * 14) +
        (hasQuestionMark ? 10 : 0) +
        (norm.length >= 25 ? 10 : 0),
        20,
        100
      );
      complianceScore = clamp(100 - compliancePenalty, 0, 100);
    }

    // Minor note penalty if user relied on hint (transparent, gentle: -4 pts on accuracy)
    if (usedHint && accuracyScore > 20) {
      accuracyScore = clamp(accuracyScore - 4, 10, 100);
    }

    // If severe compliance red flag hit, cap overall quality appropriately
    if (triggeredRedFlags.length > 0 && accuracyScore > 55) {
      accuracyScore = Math.max(30, accuracyScore - Math.round(compliancePenalty * 0.4));
    }

    var turnScore = clamp(
      accuracyScore * 0.30 +
      discoveryScore * 0.20 +
      objectionScore * 0.25 +
      empathyScore * 0.15 +
      complianceScore * 0.10,
      0,
      100
    );

    // Trust delta adjusted by customer attitude multiplier
    var attitude = Presets.findById(Presets.ATTITUDES, (config && config.attitude) || 'hesitant');
    var rawDelta = Math.round((turnScore - 50) / 3.2);
    if (triggeredRedFlags.length > 0) {
      rawDelta -= 10;
    }
    var trustDelta = rawDelta > 0
      ? Math.max(1, Math.round(rawDelta * attitude.trustMultiplier))
      : Math.min(-1, Math.round(rawDelta * (2 - attitude.trustMultiplier)));
    if (isTooShort) trustDelta = -10;
    trustDelta = clamp(trustDelta, -18, 18);

    // Build personalized improvement tip
    var tipParts = [];
    if (triggeredRedFlags.length > 0) {
      tipParts.push('【紅線警示】觸發了「' + triggeredRedFlags[0].label + '」：' + triggeredRedFlags[0].reason);
    }
    if (isTooShort) {
      tipParts.push('回覆過短，客戶感覺敷衍。建議先肯定對方顧慮，再帶出具體數據或手冊比喻回應。');
    } else if (missedPoints.length > 0) {
      tipParts.push('本輪可優先補強：' + missedPoints.slice(0, 2).join('、') + '。');
    } else {
      tipParts.push('本輪核心賣點覆蓋完整！可進一步增加一句提問來鎖定客戶下一步意向。');
    }
    if (!isTooShort && empathyHits === 0) {
      tipParts.push('建議開頭先加一句同理心緩衝（如「您的顧慮很合理」「確實」），再切入論點。');
    }
    if (!isTooShort && !hasQuestionMark && questionHits === 0) {
      tipParts.push('結尾缺少反問引導，建議補上「您覺得這樣安排合適嗎？」掌握對話節奏。');
    }

    return {
      scenarioId: scenario.id,
      stage: scenario.stage,
      stageLabel: STAGE_LABELS[scenario.stage] || '對話互動',
      userText: raw,
      accuracyScore: accuracyScore,
      discoveryScore: discoveryScore,
      objectionScore: objectionScore,
      empathyScore: empathyScore,
      complianceScore: complianceScore,
      turnScore: turnScore,
      matchedPoints: matchedPoints,
      missedPoints: missedPoints,
      triggeredRedFlags: triggeredRedFlags,
      trustDelta: trustDelta,
      improvementTip: tipParts.join(' '),
      standardAnswer: scenario.standardAnswer,
      usedHint: Boolean(usedHint)
    };
  }

  function buildTransitionReaction(evalResult, isHK, isFinal) {
    if (evalResult.triggeredRedFlags.length > 0) {
      return isHK
        ? '等等，你咁講好似有啲違規喎，我唔係好敢同你繼續傾落去。'
        : '等一下，你這麼說好像有點不合規吧？這讓我對你們的專業度有點擔心。';
    }
    if (isFinal) {
      if (evalResult.turnScore >= 72) {
        return isHK
          ? '好，今日聽你講完真係清晰好多，我對呢份規劃放心咗唔少，你遲啲 send 正式資料同計劃書畀我睇吓啦！'
          : '行，今天聽你講完非常清晰，我之前的顧慮基本打消了，麻煩你整理一份正式方案發給我看看吧！';
      }
      if (evalResult.turnScore >= 48) {
        return isHK
          ? '大致上明白咗一部分，不過有幾個細節我都仲想返去慢慢諗吓，你遲啲再覆我啦。'
          : '大概聽明白了一部分，但有幾個關鍵數據我還是想再核對考慮一下，咱們回頭再聯繫。';
      }
      return isHK
        ? '今日講嘅內容有啲含糊，我暫時仲係唔係好清楚，遲啲有需要再搵你啦。'
        : '今天聊下來我還是沒太聽明白核心差別，暫時先這樣吧，我有需要再聯繫你。';
    }
    if (evalResult.turnScore >= 75) {
      return isHK ? '嗯，你呢個解釋幾專業、幾到位。' : '嗯，你這個解釋很專業，邏輯也很清楚。';
    }
    if (evalResult.turnScore >= 50) {
      return isHK ? '聽落有一定道理，不過我仲想再問清楚一件事。' : '聽起來有一定道理，不過我還有一個關鍵問題想問清楚。';
    }
    return isHK ? '唔係好明你嘅意思，講得有啲空泛喎。' : '我覺得你說得有點籠統，還沒完全解答我的疑慮。';
  }

  function checkGlobalRedFlags(userText) {
    var NS = getNS();
    var I18n = NS.I18n;
    var Knowledge = NS.Knowledge;
    var norm = I18n.normalizeForMatch(String(userText || '').trim());
    var triggered = [];
    var allFlags = Knowledge.COMPLIANCE_RED_FLAGS || [];
    for (var r = 0; r < allFlags.length; r++) {
      var rf = allFlags[r];
      var hitPat = hasAnyPattern(norm, rf.patterns || []);
      if (hitPat && !isNegatedRedFlag(norm, hitPat)) {
        if (rf.id === 'rf_rebate' && /(违法|吊销|监狱|坐牢|无效|不能返|拒绝|不返)/.test(norm)) continue;
        if (rf.id === 'rf_abs_guarantee' && /(非保证|不保证|并非保证|分为保证)/.test(norm)) continue;
        if (rf.id === 'rf_hide_health' && /(必须如实|一定要如实|不能隐瞒|会拒赔)/.test(norm)) continue;
        triggered.push({ label: rf.label, reason: rf.reason, penalty: rf.penalty || 20 });
      }
    }
    return triggered;
  }

  function detectDiscoveryReply(userText, session) {
    var NS = getNS();
    var norm = NS.I18n.normalizeForMatch(userText || '');
    var bg = session.background;
    var isHK = session.config.dialect === 'hk';
    var answers = [];
    if (/(家庭|结婚|小孩|孩子|宝宝|家人)/.test(norm) && /(吗|呢|几|多大|有没有|情况|\?|？)/.test(userText || '')) {
      answers.push((isHK ? '屋企方面，' : '家裡的話，') + bg.family + '。');
    }
    if (/(预算|多少钱|资产|资金|存款|投资|目前投)/.test(norm) && /(吗|呢|多少|哪|怎么|\?|？)/.test(userText || '')) {
      answers.push((isHK ? '資金情況大致係：' : '資金方面大概是：') + bg.assets + '。');
    }
    if (/(担心|顾虑|痛点|目标|期限|几年|币种|美金|人民币)/.test(norm) && /(吗|呢|什么|哪|多久|\?|？)/.test(userText || '')) {
      answers.push((isHK ? '我最在意係：' : '我目前最在意的是：') + (session.config.backgroundNote || bg.painPoint));
    }
    if (bg.health && /(健康|体检|病史|结节|高血压|核保|住院|慢性病|身体)/.test(norm)) {
      answers.push((isHK ? '健康狀況方面：' : '健康狀況的話：') + bg.health + '。');
    }
    if (bg.existingCover && /(现有|已有|友邦|保诚|安盛|竞品|对比|定存|买了|保障|保单)/.test(norm)) {
      answers.push((isHK ? '現有保障／比較緊嘅：' : '現有保障或正在比較的是：') + bg.existingCover + '。');
    }
    if (bg.residencyFunds && /(身份|高才|优才|香港户口|资金|出境|外汇|过关|签单|居民)/.test(norm)) {
      answers.push((isHK ? '身份同資金情況：' : '身份與資金情況：') + bg.residencyFunds + '。');
    }
    return answers.slice(0, 3).join(' ');
  }

  function deriveOfflineMoodAndFeeling(evalResult, trust) {
    if (evalResult.triggeredRedFlags.length > 0) {
      return {
        mood: '反感',
        feeling: '對方剛才說的話明顯踩到合規紅線（' + evalResult.triggeredRedFlags[0].label + '），讓我對這間團隊非常警覺。'
      };
    }
    if (evalResult.turnScore >= 80 || trust >= 78) {
      return {
        mood: '認同',
        feeling: '講得有數據、有邏輯又站在我的角度，顧慮打消了大半，願意繼續聽具體方案。'
      };
    }
    if (evalResult.turnScore >= 65) {
      return {
        mood: '鬆動',
        feeling: '解釋得還算合理，開始比較信任對方了，不過還有一些關鍵細節想再確認清楚。'
      };
    }
    if (evalResult.turnScore >= 45) {
      return {
        mood: '疑惑',
        feeling: '聽懂了一半，但感覺關鍵數字或案例還不夠紮實，暫時不敢隨便下決定。'
      };
    }
    return {
      mood: trust <= 25 ? '冷淡' : '防備',
      feeling: '回答得太籠統或沒解答到我的痛點，覺得只是在套話推銷，不太想繼續投入時間。'
    };
  }

  function findBestMatchingPlanItem(session, userText) {
    var I18n = getNS().I18n;
    var normUser = I18n.normalizeForMatch(userText || '');
    var plan = session.plan || [];
    if (plan.length === 0) return null;
    var bestIdx = session.currentTurnIndex % plan.length;
    var bestScore = -1;
    for (var i = 0; i < plan.length; i++) {
      var sc = plan[i].scenario;
      var score = 0;
      var hay = I18n.normalizeForMatch((sc.clientPromptMainland || '') + ' ' + (sc.clientPromptHK || ''));
      // Check 2-char bigrams overlap with userText
      for (var c = 0; c < normUser.length - 1; c++) {
        var bg = normUser.slice(c, c + 2);
        if (bg.length === 2 && hay.indexOf(bg) !== -1) score += 1;
      }
      var kps = sc.keyPoints || [];
      for (var k = 0; k < kps.length; k++) {
        score += countKeywordHits(normUser, kps[k].keywords || []) * 3;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    return bestScore > 0 ? plan[bestIdx] : plan[session.currentTurnIndex % plan.length];
  }

  function processUserReply(session, userText, usedHint) {
    if (session.config && session.config.userRole === 'client') {
      var matchedItem = findBestMatchingPlanItem(session, userText);
      var demoSc = matchedItem ? matchedItem.scenario : null;
      var demoReply = demoSc
        ? demoSc.standardAnswer
        : '非常理解您的顧慮！我們會先根據您的家庭結構與資金年期，用港灣手冊中的數據與保障對比為您量身規劃，確保合規透明。請問您最在意流動性還是長期穩健增值呢？';
      var demoEval = {
        scenarioId: demoSc ? demoSc.id : 'demo',
        stage: demoSc ? demoSc.stage : 'objection',
        stageLabel: '示範應對',
        turnNumber: session.evaluations.length + 1,
        moduleName: matchedItem ? matchedItem.moduleName : (session.primaryModule ? session.primaryModule.shortName : ''),
        clientPrompt: String(userText || '').trim(),
        userText: String(userText || '').trim(),
        accuracyScore: 92,
        discoveryScore: 88,
        objectionScore: 90,
        empathyScore: 90,
        complianceScore: 100,
        turnScore: 91,
        matchedPoints: demoSc ? demoSc.keyPoints.map(function (kp) { return kp.label; }) : ['同理心回應'],
        missedPoints: [],
        triggeredRedFlags: [],
        trustDelta: 6,
        improvementTip: '此回合為「AI 資深業務員示範模式」，建議參考上方標準話術的結構與數據表達。',
        standardAnswer: demoReply,
        usedHint: false
      };
      session.evaluations.push(demoEval);
      session.currentTurnIndex += 1;
      session.trust = clamp(session.trust + 6, 5, 100);
      session.currentMood = '專業回應';
      session.currentFeeling = '示範應對要點：先認同客戶顧慮，再用 54 頁手冊標準話術與數據回應。';
      return {
        evaluation: demoEval,
        clientReply: demoReply,
        mood: session.currentMood,
        feeling: session.currentFeeling,
        trust: session.trust,
        shouldEnd: false,
        isComplete: false
      };
    }

    var planItem = session.plan[session.currentTurnIndex];
    if (!planItem) {
      session.shouldEnd = true;
      session.isComplete = true;
      return { evaluation: null, clientReply: '', mood: session.currentMood, feeling: session.currentFeeling, shouldEnd: true, isComplete: true };
    }

    var scenario = planItem.scenario;
    var evalResult = evaluateTurn(scenario, userText, session.config, usedHint);
    var isHK = session.config.dialect === 'hk';

    evalResult.turnNumber = session.evaluations.length + 1;
    evalResult.moduleName = planItem.moduleName;
    evalResult.clientPrompt = isHK ? scenario.clientPromptHK : scenario.clientPromptMainland;
    if (session.currentTurnIndex === 0 && session.messages.length > 0) {
      evalResult.clientPrompt = session.messages[0].content;
    }

    session.evaluations.push(evalResult);
    session.trust = clamp(session.trust + evalResult.trustDelta, 5, 100);

    var mf = deriveOfflineMoodAndFeeling(evalResult, session.trust);
    session.currentMood = mf.mood;
    session.currentFeeling = mf.feeling;

    var discoveryAnswer = detectDiscoveryReply(userText, session);
    var isLastPoolItem = session.currentTurnIndex >= session.plan.length - 1;
    var clientReply = '';

    if (isLastPoolItem) {
      clientReply = (discoveryAnswer ? discoveryAnswer + '\n\n' : '') + buildTransitionReaction(evalResult, isHK, true);
      session.shouldEnd = true;
      session.isComplete = true;
    } else {
      session.currentTurnIndex += 1;
      var nextItem = session.plan[session.currentTurnIndex];
      var nextPrompt = formatPromptWithAttitude(nextItem.scenario, session.config, false);
      var leadIn = evalResult.turnScore >= 70
        ? (scenario.followUpOnStrong ? '' : buildTransitionReaction(evalResult, isHK, false))
        : (evalResult.triggeredRedFlags.length > 0
            ? buildTransitionReaction(evalResult, isHK, false)
            : (scenario.followUpOnWeak || buildTransitionReaction(evalResult, isHK, false)));

      var parts = [];
      if (discoveryAnswer) parts.push(discoveryAnswer);
      parts.push(leadIn || buildTransitionReaction(evalResult, isHK, false));
      clientReply = parts.join(' ') + '\n\n' + nextPrompt;
    }

    return {
      evaluation: evalResult,
      clientReply: clientReply,
      mood: mf.mood,
      feeling: mf.feeling,
      trust: session.trust,
      shouldEnd: Boolean(session.shouldEnd),
      isComplete: session.isComplete
    };
  }

  function scoreToGrade(score) {
    if (score >= 90) return 'S';
    if (score >= 80) return 'A';
    if (score >= 70) return 'B';
    if (score >= 60) return 'C';
    return 'D';
  }

  function gradeVerdict(grade, totalScore, redFlagCount) {
    if (redFlagCount > 0) {
      return '本場觸發了 ' + redFlagCount + ' 次合規紅線（已嚴重扣分並警示），實戰前務必優先修正反返佣、如實申報與保證邊界表達！';
    }
    var map = {
      S: '大師級表現！精準掌握手冊數據、比喻與需求引導，且合規零失誤，可直接上場成交。',
      A: '非常優秀！核心賣點與異議處理紮實，再補足少許細節與提問節奏就能達標竿水準。',
      B: '穩健合格！具備基本顧問邏輯，但部分關鍵數字或手冊經典比喻遺漏，仍有明顯提升空間。',
      C: '有待加強。面對挑剔客戶時說服力偏弱，建議先複習標準參考話術再重練一遍。',
      D: '建議重練。回覆過短或核心論點缺失較多，可開啟「訓練模式＋錦囊提示」逐輪熟悉手冊。'
    };
    return map[grade] || map.C;
  }

  function generateReport(session) {
    var evals = session.evaluations || [];
    if (evals.length === 0) {
      return {
        sessionId: session.id,
        createdAt: new Date().toISOString(),
        engineUsed: 'offline',
        totalScore: 0,
        grade: 'D',
        verdict: '尚未有可評分的對話回合。',
        finalTrust: session.trust,
        initialTrust: session.initialTrust,
        hintsUsedCount: 0,
        dimensions: DIMENSION_META.map(function (m) {
          return { key: m.key, label: m.label, weight: m.weight, desc: m.desc, score: 0 };
        }),
        strengths: [],
        topImprovements: ['至少完成 1 輪以上完整回覆，才能產生具參考價值的改善建議。'],
        redFlagSummary: [],
        turnReviews: []
      };
    }

    var sums = { accuracy: 0, discovery: 0, objection: 0, empathy: 0, compliance: 0 };
    var hintsUsed = 0;
    var allRedFlags = [];
    var missedFreq = {};
    var strengthSet = [];

    for (var i = 0; i < evals.length; i++) {
      var ev = evals[i];
      sums.accuracy += ev.accuracyScore;
      sums.discovery += ev.discoveryScore;
      sums.objection += ev.objectionScore;
      sums.empathy += ev.empathyScore;
      sums.compliance += ev.complianceScore;
      if (ev.usedHint) hintsUsed++;

      var rfs = ev.triggeredRedFlags || [];
      for (var r = 0; r < rfs.length; r++) {
        allRedFlags.push({
          turnNumber: ev.turnNumber || (i + 1),
          label: rfs[r].label,
          reason: rfs[r].reason,
          penalty: rfs[r].penalty
        });
      }

      var missed = ev.missedPoints || [];
      for (var m = 0; m < missed.length; m++) {
        missedFreq[missed[m]] = (missedFreq[missed[m]] || 0) + 1;
      }

      var matched = ev.matchedPoints || [];
      for (var p = 0; p < matched.length; p++) {
        if (strengthSet.indexOf(matched[p]) === -1 && strengthSet.length < 4) {
          strengthSet.push(matched[p]);
        }
      }
    }

    var n = evals.length;
    var dimensions = DIMENSION_META.map(function (meta) {
      return {
        key: meta.key,
        label: meta.label,
        weight: meta.weight,
        desc: meta.desc,
        score: clamp(sums[meta.key] / n, 0, 100)
      };
    });

    var weightedTotal = 0;
    for (var d = 0; d < dimensions.length; d++) {
      weightedTotal += dimensions[d].score * dimensions[d].weight;
    }
    var totalScore = clamp(weightedTotal, 0, 100);
    var grade = scoreToGrade(totalScore);

    // Derive Top 3 concrete improvements
    var topImprovements = [];
    if (allRedFlags.length > 0) {
      var uniqLabels = [];
      for (var u = 0; u < allRedFlags.length; u++) {
        if (uniqLabels.indexOf(allRedFlags[u].label) === -1) {
          uniqLabels.push(allRedFlags[u].label);
        }
      }
      topImprovements.push('優先杜絕合規紅線：本場觸發 ' + allRedFlags.length + ' 次（「' + uniqLabels.slice(0, 3).join('」、「') + '」），切記嚴守香港監管底線。');
    }

    var sortedMissed = Object.keys(missedFreq).sort(function (a, b) {
      return missedFreq[b] - missedFreq[a];
    });
    if (sortedMissed.length > 0) {
      topImprovements.push('補強核心遺漏賣點：重點背熟「' + sortedMissed.slice(0, 2).join('」、「') + '」相關數據與比喻。');
    }

    // Find lowest non-compliance dimension to advise
    var weakestDim = dimensions.slice().sort(function (a, b) { return a.score - b.score; })[0];
    if (weakestDim && topImprovements.length < 3) {
      var dimAdvice = {
        accuracy: '提升產品數據精準度：把收益率、回本年期、賠付比例與監管數據背熟，能讓挑剔客戶快速信服。',
        discovery: '強化「先問後講」結構：每輪回覆結尾多加一句確認需求或推進決策的開放式提問。',
        objection: '多用手冊經典比喻（短褲vs大衣、卸妝照、千足金、迪士尼員工通道、退休沙漠圖），大幅降低客戶理解門檻。',
        empathy: '開場先接住情緒：在反駁異議前先說「您的顧慮非常合理」「先恭喜您有這個意識」，再切入專業證據。',
        compliance: '嚴守合規表達邊界：明確區分「保證」與「非保證」，堅決拒絕返佣與不實健康申報。'
      };
      topImprovements.push(dimAdvice[weakestDim.key]);
    }
    if (topImprovements.length < 3) {
      topImprovements.push('可在「考試模式（關閉錦囊提示）」下再挑戰一次，檢驗真實獨立應對能力。');
    }

    if (strengthSet.length === 0) {
      strengthSet.push('已成功完成模擬對話流程，踏出實戰演練第一步。');
    }

    return {
      sessionId: session.id,
      createdAt: new Date().toISOString(),
      engineUsed: 'offline',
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
      totalScore: totalScore,
      grade: grade,
      verdict: gradeVerdict(grade, totalScore, allRedFlags.length),
      finalTrust: session.trust,
      initialTrust: session.initialTrust,
      hintsUsedCount: hintsUsed,
      dimensions: dimensions,
      strengths: strengthSet,
      topImprovements: topImprovements.slice(0, 3),
      redFlagSummary: allRedFlags,
      turnReviews: evals.map(function (ev, idx) {
        return {
          turnNumber: ev.turnNumber || (idx + 1),
          stageLabel: ev.stageLabel,
          moduleName: ev.moduleName || session.primaryModule.shortName,
          clientPrompt: ev.clientPrompt,
          userText: ev.userText,
          turnScore: ev.turnScore,
          matchedPoints: ev.matchedPoints,
          missedPoints: ev.missedPoints,
          triggeredRedFlags: ev.triggeredRedFlags,
          improvementTip: ev.improvementTip,
          standardAnswer: ev.standardAnswer,
          usedHint: ev.usedHint
        };
      })
    };
  }

  global.SalesTrainer = global.SalesTrainer || {};
  global.SalesTrainer.OfflineEngine = {
    STAGE_ORDER: STAGE_ORDER,
    STAGE_LABELS: STAGE_LABELS,
    DIMENSION_META: DIMENSION_META,
    createSession: createSession,
    getOpeningMessage: getOpeningMessage,
    getCurrentScenario: getCurrentScenario,
    checkGlobalRedFlags: checkGlobalRedFlags,
    evaluateTurn: evaluateTurn,
    detectDiscoveryReply: detectDiscoveryReply,
    processUserReply: processUserReply,
    generateReport: generateReport
  };
})(typeof window !== 'undefined' ? window : globalThis);
