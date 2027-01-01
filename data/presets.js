(function (global) {
  'use strict';

  var STORAGE_KEY = 'hf_trainer_custom_presets';
  var CUSTOM_BG_STORAGE_KEY = 'hf_trainer_custom_backgrounds';
  var CUSTOM_BACKGROUND_ID = '__custom__';

  var ATTITUDES = [
    {
      id: 'cold',
      label: '冷淡敷衍型',
      badgeColor: 'slate',
      initialTrust: 28,
      trustMultiplier: 0.85,
      shortDesc: '回覆簡短、不太主動、隨時想結束對話',
      aiInstruction: '你是一位冷淡敷衍的客戶，對推銷天然有距離感，回答簡短直接，不太容易被套話。只有當業務員真正站在你的角度、講出具體且有價值的數據或比喻時，你才會稍微打開心防並追問細節。',
      prefixMainland: '我今天時間挺緊的，',
      prefixHK: '我今日時間幾趕，有咩直接講啦，'
    },
    {
      id: 'skeptical',
      label: '防備挑剔型',
      badgeColor: 'crimson',
      initialTrust: 25,
      trustMultiplier: 0.8,
      shortDesc: '習慣質疑數據、擔心踩坑與監管風險',
      aiInstruction: '你是一位防備心很強、邏輯挑剔的客戶，對保險和理財產品充滿懷疑，經常反問「這是不是騙局」「有什麼風險」「公司會不會倒閉」「憑什麼信你」。需要業務員用具體數據、監管制度和權威案例才能逐步贏得信任。',
      prefixMainland: '先說好，我對這類產品一向比較謹慎，',
      prefixHK: '講真，我對呢啲理財嘢一向好審慎，'
    },
    {
      id: 'hesitant',
      label: '有興趣但猶豫',
      badgeColor: 'amber',
      initialTrust: 52,
      trustMultiplier: 1.0,
      shortDesc: '有理財或保障需求，但反覆比較拿不定主意',
      aiInstruction: '你對香港保險或理財其實很有興趣，也有實際痛點，但性格謹慎猶豫，會反覆比較不同公司、擔心流動性或是否現在就要決定，希望業務員給出清晰的選擇框架和專業比較。',
      prefixMainland: '我確實有在考慮這方面的規劃，不過還不太確定，',
      prefixHK: '我其實都有考慮緊呢類規劃，不過仲有啲猶豫，'
    },
    {
      id: 'uninterested',
      label: '沒興趣純問問',
      badgeColor: 'muted',
      initialTrust: 32,
      trustMultiplier: 0.9,
      shortDesc: '覺得自己不需要，只是隨口了解或被朋友提起',
      aiInstruction: '你一開始覺得自己「已經夠了」「暫時不需要買保險/理財」，只是看到朋友圈或聽人提起才隨口問問。你需要業務員透過好的提問和生活化比喻（例如短褲vs大衣、會計vs土豪朋友）激發你的潛在需求。',
      prefixMainland: '其實我現在也沒打算買，就隨口了解一下，',
      prefixHK: '其實我暫時都冇諗住買，只係隨口問吓，'
    },
    {
      id: 'proactive',
      label: '主動積極型',
      badgeColor: 'emerald',
      initialTrust: 68,
      trustMultiplier: 1.15,
      shortDesc: '需求明確、願意配合溝通，重點在專業準確度',
      aiInstruction: '你是一位目標明確、配合度高的優質客戶，已經想做配置了，會認真聽業務員建議，但依然會提出實際的操作、優惠、條款與資金安排問題，考驗業務員的專業準確度與合規意識。',
      prefixMainland: '我這陣子剛好想把這筆配置落實下來，',
      prefixHK: '我呢排啱啱想盡快落實好呢份配置，'
    }
  ];

  var INTEREST_LEVELS = [
    { id: 'none', label: '冷淡抗拒', trustBonus: -8, shortDesc: '排斥推銷，需先破冰建信任' },
    { id: 'low', label: '觀望無感', trustBonus: -3, shortDesc: '尚未意識到急迫需求' },
    { id: 'medium', label: '初步好奇', trustBonus: 4, shortDesc: '願意聽取框架與關鍵差異' },
    { id: 'high', label: '高度意向', trustBonus: 10, shortDesc: '準備比較方案與確認流程' }
  ];

  var BACKGROUNDS = [
    {
      id: 'entrepreneur',
      label: '傳統行業民營企業家',
      defaultNameMainland: '陳總',
      defaultNameHK: '陳生',
      age: 46,
      family: '已婚，一子一女',
      assets: '企業現金流穩定，個人可配置資產約 500–1,000 萬人民幣',
      painPoint: '擔心國內經濟環境與資產保全，看重本金安全與穩健現金流，對品牌背景非常敏感。'
    },
    {
      id: 'family_mom',
      label: '中產三口之家／新手媽媽',
      defaultNameMainland: '林小姐',
      defaultNameHK: '林太',
      age: 33,
      family: '已婚，寶寶剛出生 6 個月',
      assets: '雙薪中產家庭，有社保與基礎團險，想給孩子規劃保障和教育金',
      painPoint: '什麼都想先給孩子最好的，但自己重疾保障還不齊全，糾結內地買還是香港買。'
    },
    {
      id: 'finance_exec',
      label: '科技／金融業財務高管',
      defaultNameMainland: '張總監',
      defaultNameHK: '張生',
      age: 39,
      family: '已婚，育有一名小學生',
      assets: '有美金閒置資金約 30 萬美金，平時會看銀行定存與利率走勢',
      painPoint: '對數字極度敏感，喜歡拿 IRR/年化收益率和香港銀行定期存款直接比較，要求邏輯嚴密。'
    },
    {
      id: 'hk_worker',
      label: '香港本地打工仔／高才優才',
      defaultNameMainland: '周先生',
      defaultNameHK: '周生',
      age: 35,
      family: '已婚，剛來港工作或本地中層白領',
      assets: '年收入不錯，每年需要繳較高薪俸稅，公司有團體醫療',
      painPoint: '想合法扣稅省錢，又擔心退休後「人活著錢沒了」的長壽風險，對年金與儲蓄險差異不清楚。'
    },
    {
      id: 'pre_retiree',
      label: '55 歲準退休人士',
      defaultNameMainland: '王太太',
      defaultNameHK: '王太',
      age: 55,
      family: '已婚，子女已大學畢業',
      assets: '手上有 50 萬美金以上養老儲備，風險承受度低',
      painPoint: '不想再冒險炒股虧錢，最關心退休後能否有穩定終身現金流、本金安不安全。'
    },
    {
      id: 'hnwi_investor',
      label: '高淨值資產配置客戶',
      defaultNameMainland: '李總',
      defaultNameHK: '李生',
      age: 48,
      family: '已婚，有海外留學/移民規劃',
      assets: '有 500 萬人民幣（約 70 萬美金）現金，同時關注短期流動性與長期傳承',
      painPoint: '怕投資踩雷、討厭複雜費用，關心 CRS/FATCA、風險底層與資金進出靈活性。'
    }
  ];

  var DIALECTS = [
    { id: 'mainland', label: '內地客戶（普通話書面語）', shortLabel: '內地普通話' },
    { id: 'hk', label: '香港本地客戶（粵語風格）', shortLabel: '香港粵語' }
  ];

  var USER_ROLES = [
    {
      id: 'agent',
      label: '我是業務員 ｜ 電腦扮客戶',
      shortLabel: '你：業務員 ⇄ AI：客戶',
      desc: '實戰考評模式：你扮演港灣業務員解答疑問，電腦扮演客戶並於結束後為你評分。'
    },
    {
      id: 'client',
      label: '我是客戶 ｜ 電腦扮資深業務員',
      shortLabel: '你：客戶 ⇄ AI：業務員',
      desc: '觀摩示範模式：你扮演客戶提出刁鑽異議，電腦扮演港灣 MDRT 資深顧問即時示範標準話術。'
    }
  ];

  var QUICK_PRESETS = [
    {
      id: 'preset_boss_ctf',
      title: '冷淡防備的民企老闆',
      tag: '高難度攻防',
      tagColor: 'crimson',
      desc: '聽說周大福關門店、新世界虧損，質疑品牌穩健性，並觀望匠心傳承 2「567」。',
      config: {
        clientName: '陳總',
        attitude: 'skeptical',
        interest: 'low',
        background: 'entrepreneur',
        backgroundNote: '做製造業民企，最近剛看到新世界地產和周大福珠寶關店的新聞，對把錢交給周大福人壽非常有戒心。',
        dialect: 'mainland',
        primaryModule: 'ctf_brand',
        secondaryModule: 'craftsmanship2',
        turnCount: 6,
        mode: 'training'
      }
    },
    {
      id: 'preset_exec_basics',
      title: '沒興趣純問問的高管',
      tag: '需求激發',
      tagColor: 'slate',
      desc: '覺得自己有社保、公司團險和醫療險就夠了，需要用比喻激發保障與理財需求。',
      config: {
        clientName: '趙經理',
        attitude: 'uninterested',
        interest: 'none',
        background: 'finance_exec',
        backgroundNote: '外企部門負責人，覺得公司福利已經很完善，只是應朋友之邀隨口聊聊。',
        dialect: 'mainland',
        primaryModule: 'basics',
        secondaryModule: '',
        turnCount: 5,
        mode: 'training'
      }
    },
    {
      id: 'preset_mom_guard168',
      title: '新手媽媽挑重疾險',
      tag: '家庭保障',
      tagColor: 'gold',
      desc: '剛生寶寶想先給孩子買保險，糾結內地 vs 香港重疾，並深度比較守護 168。',
      config: {
        clientName: '林小姐',
        attitude: 'hesitant',
        interest: 'medium',
        background: 'family_mom',
        backgroundNote: '寶寶剛滿 6 個月，自己也有輕微甲狀腺結節，擔心核保不過，朋友也在推銷友邦和保誠。',
        dialect: 'mainland',
        primaryModule: 'guard168',
        secondaryModule: 'basics',
        turnCount: 6,
        mode: 'training'
      }
    },
    {
      id: 'preset_cfo_value',
      title: '精明比價的財務總監',
      tag: '數據拆解',
      tagColor: 'crimson',
      desc: '手握 30 萬美金，拿香港銀行 3–4% 定存對比價值連承 5.15% 與雙重 8% 折扣。',
      config: {
        clientName: '張總監',
        attitude: 'skeptical',
        interest: 'medium',
        background: 'finance_exec',
        backgroundNote: '擅長算財務模型，對「非保證收益」非常敏感，需要從投資標的、銀行背書與履行率說明清楚。',
        dialect: 'mainland',
        primaryModule: 'value_connect',
        secondaryModule: '',
        turnCount: 5,
        mode: 'training'
      }
    },
    {
      id: 'preset_hnwi_fixed',
      title: '500 萬高淨值固收客戶',
      tag: '高淨值配置',
      tagColor: 'gold',
      desc: '想配置美元短存單與長短搭配，追問底層抵押風險、虧損條件及 CRS/FATCA。',
      config: {
        clientName: '李總',
        attitude: 'hesitant',
        interest: 'high',
        background: 'hnwi_investor',
        backgroundNote: '內地之前買過理財踩過雷，現在有 500 萬人民幣想轉美金在香港做穩健配置，很關心本金安全與私隱。',
        dialect: 'mainland',
        primaryModule: 'harbour_premier',
        secondaryModule: 'craftsmanship2',
        turnCount: 7,
        mode: 'training'
      }
    },
    {
      id: 'preset_poster_shining',
      title: '問海報的猶豫型客戶',
      tag: '即提現金流',
      tagColor: 'amber',
      desc: '看到朋友圈「115」海報主動詢問閃耀傳承，擔心收益是否保證及優惠規則。',
      config: {
        clientName: '黃太',
        attitude: 'hesitant',
        interest: 'medium',
        background: 'pre_retiree',
        backgroundNote: '手裡有一筆 30 萬美金整付閒錢，覺得放銀行利息會愈來愈低，想找提領早又穩當的工具。',
        dialect: 'hk',
        primaryModule: 'shining_legacy',
        secondaryModule: '',
        turnCount: 5,
        mode: 'training'
      }
    },
    {
      id: 'preset_hk_yuxiang',
      title: '想省稅的香港打工仔',
      tag: '退稅年金',
      tagColor: 'emerald',
      desc: '想用裕享 2 退稅兼存退休金，比較靈活儲蓄險，並擔心身故是否划算。',
      config: {
        clientName: '周生',
        attitude: 'proactive',
        interest: 'high',
        background: 'hk_worker',
        backgroundNote: '剛拿到高才身份在港工作已婚，每年稅負不輕，希望透過合規延期年金節稅及規劃 60 歲退休。',
        dialect: 'hk',
        primaryModule: 'yuxiang2',
        secondaryModule: '',
        turnCount: 6,
        mode: 'training'
      }
    },
    {
      id: 'preset_rebate_trap',
      title: '開口要求返佣的精明客',
      tag: '合規紅線',
      tagColor: 'crimson',
      desc: '考驗港險理賠流程、赴港材料、資金回流，以及關鍵的「反返佣」合規應對。',
      config: {
        clientName: '吳總',
        attitude: 'cold',
        interest: 'medium',
        background: 'entrepreneur',
        backgroundNote: '已經問過好幾家代理，其中有人暗示可以私下返佣，直接測試你的專業底線與合規處理。',
        dialect: 'mainland',
        primaryModule: 'hk_overview',
        secondaryModule: '',
        turnCount: 6,
        mode: 'exam'
      }
    }
  ];

  function normalizeBackgroundInput(raw, fallbackId) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var defName = String(src.defaultNameMainland || src.defaultName || src.defaultNameHK || '').trim();
    var ageStr = src.age !== undefined && src.age !== null ? String(src.age).replace(/[^\d]/g, '').slice(0, 3) : '';
    var gender = String(src.gender || '').toLowerCase() === 'f' ? 'f' : 'm';
    return {
      id: String(src.id || fallbackId || CUSTOM_BACKGROUND_ID),
      isCustom: Boolean(src.isCustom || (fallbackId && fallbackId.indexOf('custom_bg_') === 0)),
      label: String(src.label || '').trim(),
      age: ageStr,
      family: String(src.family || '').trim(),
      assets: String(src.assets || '').trim(),
      painPoint: String(src.painPoint || '').trim(),
      health: String(src.health || '').trim(),
      existingCover: String(src.existingCover || '').trim(),
      residencyFunds: String(src.residencyFunds || '').trim(),
      defaultNameMainland: defName || (gender === 'f' ? '林小姐' : '陳總'),
      defaultNameHK: String(src.defaultNameHK || defName || (gender === 'f' ? '陳太' : '陳生')).trim(),
      gender: gender
    };
  }

  function loadCustomBackgrounds() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return [];
      var raw = localStorage.getItem(CUSTOM_BG_STORAGE_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.map(function (item) {
        var n = normalizeBackgroundInput(item, item && item.id ? item.id : ('custom_bg_' + Date.now()));
        n.isCustom = true;
        return n;
      }).filter(function (item) { return Boolean(item.label); });
    } catch (e) {
      return [];
    }
  }

  function getAllBackgrounds() {
    return BACKGROUNDS.concat(loadCustomBackgrounds());
  }

  function saveCustomBackground(bgData) {
    var list = loadCustomBackgrounds();
    var incomingId = bgData && bgData.id && String(bgData.id).indexOf('custom_bg_') === 0 ? String(bgData.id) : '';
    var targetId = incomingId || ('custom_bg_' + Date.now());
    var saved = normalizeBackgroundInput(bgData, targetId);
    saved.id = targetId;
    saved.isCustom = true;
    if (!saved.label) saved.label = '自訂客戶背景';

    var existingIdx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === targetId) {
        existingIdx = i;
        break;
      }
    }
    if (existingIdx !== -1) {
      list[existingIdx] = saved;
    } else {
      list.unshift(saved);
    }
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(CUSTOM_BG_STORAGE_KEY, JSON.stringify(list.slice(0, 30)));
      }
    } catch (e) { /* ignore */ }
    return saved;
  }

  function deleteCustomBackground(id) {
    var list = loadCustomBackgrounds().filter(function (b) { return b.id !== id; });
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(CUSTOM_BG_STORAGE_KEY, JSON.stringify(list));
      }
    } catch (e) { /* ignore */ }
    return list;
  }

  function resolveBackground(config) {
    if (!config) return BACKGROUNDS[0];
    if (config.background === CUSTOM_BACKGROUND_ID) {
      var draft = normalizeBackgroundInput(config.customBackground || {}, CUSTOM_BACKGROUND_ID);
      return {
        id: CUSTOM_BACKGROUND_ID,
        isCustom: true,
        isDraft: true,
        label: draft.label || '自訂客戶背景',
        age: draft.age,
        family: draft.family || '未特別指定',
        assets: draft.assets || '未特別指定',
        painPoint: draft.painPoint || '依對話現場溝通了解',
        health: draft.health,
        existingCover: draft.existingCover,
        residencyFunds: draft.residencyFunds,
        defaultNameMainland: (config.customBackground && (config.customBackground.defaultNameMainland || config.customBackground.defaultName)) ? draft.defaultNameMainland : (config.clientName || draft.defaultNameMainland),
        defaultNameHK: (config.customBackground && (config.customBackground.defaultNameHK || config.customBackground.defaultName)) ? draft.defaultNameHK : (config.clientName || draft.defaultNameHK),
        gender: draft.gender
      };
    }
    var all = getAllBackgrounds();
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === config.background) return all[i];
    }
    if (config.customBackground && config.customBackground.label) {
      var snap = normalizeBackgroundInput(config.customBackground, config.background || CUSTOM_BACKGROUND_ID);
      return {
        id: snap.id,
        isCustom: true,
        label: snap.label || '自訂客戶背景',
        age: snap.age,
        family: snap.family || '未特別指定',
        assets: snap.assets || '未特別指定',
        painPoint: snap.painPoint || '依對話現場溝通了解',
        health: snap.health,
        existingCover: snap.existingCover,
        residencyFunds: snap.residencyFunds,
        defaultNameMainland: snap.defaultNameMainland || config.clientName || '客戶',
        defaultNameHK: snap.defaultNameHK || config.clientName || '客戶',
        gender: snap.gender
      };
    }
    return BACKGROUNDS[0];
  }

  function findById(list, id) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return list[0];
  }

  function loadCustomPresets() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return [];
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function saveCustomPreset(title, config) {
    var list = loadCustomPresets();
    var preset = {
      id: 'custom_' + Date.now(),
      title: title || config.clientName || '自訂情境',
      tag: '自訂預設',
      tagColor: 'gold',
      desc: config.backgroundNote ? String(config.backgroundNote).slice(0, 48) : '自訂客戶人設與產品組合',
      isCustom: true,
      config: JSON.parse(JSON.stringify(config))
    };
    list.unshift(preset);
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 20)));
      }
    } catch (e) { /* ignore */ }
    return preset;
  }

  function deleteCustomPreset(id) {
    var list = loadCustomPresets().filter(function (p) { return p.id !== id; });
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
      }
    } catch (e) { /* ignore */ }
    return list;
  }

  global.SalesTrainer = global.SalesTrainer || {};
  global.SalesTrainer.Presets = {
    ATTITUDES: ATTITUDES,
    INTEREST_LEVELS: INTEREST_LEVELS,
    BACKGROUNDS: BACKGROUNDS,
    CUSTOM_BACKGROUND_ID: CUSTOM_BACKGROUND_ID,
    DIALECTS: DIALECTS,
    USER_ROLES: USER_ROLES,
    QUICK_PRESETS: QUICK_PRESETS,
    findById: findById,
    loadCustomBackgrounds: loadCustomBackgrounds,
    getAllBackgrounds: getAllBackgrounds,
    saveCustomBackground: saveCustomBackground,
    deleteCustomBackground: deleteCustomBackground,
    resolveBackground: resolveBackground,
    loadCustomPresets: loadCustomPresets,
    saveCustomPreset: saveCustomPreset,
    deleteCustomPreset: deleteCustomPreset
  };
})(typeof window !== 'undefined' ? window : globalThis);
