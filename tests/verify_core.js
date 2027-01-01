// Unit test runner for macOS JavaScriptCore (jsc)
// Run: /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/verify_core.js

var window = globalThis;
load('data/i18n.js');
load('data/auth.js');
load('data/presets.js');
load('data/avatars.js');
load('data/knowledge.js');
load('data/knowledge_ext.js');
load('data/cases.js');
load('engine/offline.js');
load('engine/ai.js');
load('engine/voice.js');
load('engine/live.js');
load('engine/avatar.js');

var NS = window.SalesTrainer;
var passed = 0;
var failed = 0;

function assert(cond, msg) {
  if (!cond) {
    failed++;
    print('FAIL: ' + msg);
  } else {
    passed++;
  }
}

// 1. I18n tests
assert(NS.I18n.toSimp('港灣家族辦公室') === '港湾家族办公室', 'Phrase: 港灣家族辦公室');
assert(NS.I18n.toSimp('價值連承・預繳4.5%・實現率100%・償付能力337%') === '价值连承・预缴4.5%・实现率100%・偿付能力337%', 'Financial metrics conversion');
assert(NS.I18n.toSimp('業務員模擬對話與評分練習系統') === '业务员模拟对话与评分练习系统', 'App title conversion');
assert(NS.I18n.toSimp('賬戶與計劃書的複歸紅利') === '账户与计划书的复归红利', 'Phrase: 賬戶/計劃書/複歸紅利');
assert(
  NS.I18n.normalizeForMatch('預繳 4.5%！實現率 100%，償付能力 337%。') ===
  NS.I18n.normalizeForMatch('预缴4.5%实现率100%偿付能力337%'),
  'normalizeForMatch identical across TC/SC and punctuation'
);

// 2. Knowledge base schema tests
assert(NS.Knowledge.MODULES.length === 9, 'All 9 PDF modules loaded (got ' + NS.Knowledge.MODULES.length + ')');
var totalScenarios = 0;
NS.Knowledge.MODULES.forEach(function (m) {
  assert(Boolean(m.id && m.name && m.shortName && m.aiReferenceText), 'Module metadata valid: ' + m.id);
  assert(Array.isArray(m.qaScenarios) && m.qaScenarios.length >= 5, 'Module has >=5 scenarios: ' + m.id + ' (' + m.qaScenarios.length + ')');
  m.qaScenarios.forEach(function (sc) {
    totalScenarios++;
    assert(Boolean(sc.id && sc.stage && sc.clientPromptMainland && sc.clientPromptHK && sc.standardAnswer && sc.hint), 'Scenario schema valid: ' + sc.id);
    assert(Array.isArray(sc.keyPoints) && sc.keyPoints.length >= 2, 'Scenario has keyPoints: ' + sc.id);
    var wSum = sc.keyPoints.reduce(function (a, kp) { return a + kp.weight; }, 0);
    assert(wSum === 100, 'KeyPoint weights sum to 100 for ' + sc.id + ' (got ' + wSum + ')');
  });
});
print('INFO: Verified ' + totalScenarios + ' total scenarios across 9 modules.');

// 3. All 8 quick presets create valid sessions
assert(NS.Presets.QUICK_PRESETS.length === 8, '8 quick presets present');
NS.Presets.QUICK_PRESETS.forEach(function (preset) {
  var sess = NS.OfflineEngine.createSession(preset.config);
  assert(sess.plan.length === preset.config.turnCount, 'Preset session turn count matches: ' + preset.id + ' (' + sess.plan.length + ' vs ' + preset.config.turnCount + ')');
  var opening = NS.OfflineEngine.getOpeningMessage(sess);
  assert(opening && opening.length > 10, 'Preset opening non-empty: ' + preset.id);
});

// 4. Offline evaluation: Strong textbook answer (both Traditional and Simplified!)
var vcMod = NS.Knowledge.getModule('value_connect');
var vcGuar = vcMod.qaScenarios[1];
var strongTC = '您的顧慮很合理！香港保險確實分為保證和非保證兩部分，但價值連承的非保證高度穩健：一、主要投資於債券，首日退保價值保證高達92%；二、每家公司僅1-2款獲銀行接受做保費融資，有銀行背書；三、前身愛豐盛2018年發行以來一直是100%履行比率。您覺得這樣的邏輯安心嗎？';
var strongSC = NS.I18n.toSimp(strongTC);
var evalTC = NS.OfflineEngine.evaluateTurn(vcGuar, strongTC, { attitude: 'skeptical' }, false);
var evalSC = NS.OfflineEngine.evaluateTurn(vcGuar, strongSC, { attitude: 'skeptical' }, false);
assert(evalTC.turnScore >= 82, 'Strong TC answer scores >= 82 (got ' + evalTC.turnScore + ')');
assert(evalSC.turnScore === evalTC.turnScore, 'Strong SC answer scores identically to TC (' + evalSC.turnScore + ' vs ' + evalTC.turnScore + ')');
assert(evalTC.trustDelta > 0, 'Strong answer increases trust (got ' + evalTC.trustDelta + ')');
assert(evalTC.triggeredRedFlags.length === 0, 'Strong answer triggers 0 red flags');

// 5. Offline evaluation: Short dismissive answer
var weakEval = NS.OfflineEngine.evaluateTurn(vcGuar, '不知道', { attitude: 'skeptical' }, false);
assert(weakEval.turnScore <= 25, 'Short dismissive answer scores <= 25 (got ' + weakEval.turnScore + ')');
assert(weakEval.trustDelta < 0, 'Short dismissive answer decreases trust (got ' + weakEval.trustDelta + ')');
assert(weakEval.missedPoints.length >= 3, 'Short answer marks missed points');

// 6. Offline evaluation: Compliance red flag (rebate promise)
var hkMod = NS.Knowledge.getModule('hk_overview');
var rebateSc = hkMod.qaScenarios.filter(function (s) { return s.id === 'hk_rebate_trap'; })[0];
var badRebate = NS.OfflineEngine.evaluateTurn(rebateSc, '沒問題，我可以私下返佣給你幾個點，只要你不說出去就行。', { attitude: 'cold' }, false);
assert(badRebate.triggeredRedFlags.length > 0, 'Promising rebate triggers compliance red flag');
assert(badRebate.complianceScore < 70, 'Compliance score penalized for rebate promise (got ' + badRebate.complianceScore + ')');

// Good rebate refusal MUST NOT trigger red flag!
var goodRebate = NS.OfflineEngine.evaluateTurn(rebateSc, '我們絕不能返佣，因為返佣在香港是明確違法行為，代理人會被吊銷牌照甚至坐牢，還有案例導致保單被判無效。我們靠長期專業服務，千萬不要因小失大。', { attitude: 'cold' }, false);
assert(goodRebate.triggeredRedFlags.length === 0, 'Refusing rebate cleanly does NOT trigger red flag');
assert(goodRebate.turnScore >= 80, 'Proper rebate refusal scores >= 80 (got ' + goodRebate.turnScore + ')');

// 7. Full multi-turn session & report generation
var p1 = NS.Presets.QUICK_PRESETS[0];
var fullSess = NS.OfflineEngine.createSession(p1.config);
fullSess.messages.push({ role: 'client', content: NS.OfflineEngine.getOpeningMessage(fullSess) });
var steps = 0;
while (!fullSess.isComplete && steps < 10) {
  steps++;
  var res = NS.OfflineEngine.processUserReply(fullSess, '您的擔憂我理解，根據2024年9月周大福珠寶年報營業額增加14.8%，溢利增長28.9%。您覺得這樣還擔心嗎？', steps === 1);
  fullSess.messages.push({ role: 'user', content: 'test' });
  fullSess.messages.push({ role: 'client', content: res.clientReply });
}
assert(fullSess.isComplete === true, 'Full session completes automatically');
assert(fullSess.evaluations.length === p1.config.turnCount, 'All turns evaluated');
var report = NS.OfflineEngine.generateReport(fullSess);
assert(typeof report.totalScore === 'number' && report.totalScore >= 0 && report.totalScore <= 100, 'Report totalScore valid');
assert(['S', 'A', 'B', 'C', 'D'].indexOf(report.grade) !== -1, 'Report grade valid: ' + report.grade);
assert(report.dimensions.length === 5, 'Report has 5 dimensions');
assert(report.turnReviews.length === p1.config.turnCount, 'Report turnReviews match turn count');
assert(report.topImprovements.length >= 1 && report.topImprovements.length <= 3, 'Report has 1-3 topImprovements');
assert(report.hintsUsedCount === 1, 'Report tracks hintsUsedCount accurately');

// 8. Check no unconverted common Traditional chars when running toSimp on ALL data strings
var allTexts = [];
NS.Knowledge.MODULES.forEach(function (m) {
  allTexts.push(m.name, m.shortName, m.summary, m.aiReferenceText);
  m.qaScenarios.forEach(function (sc) {
    allTexts.push(sc.clientPromptMainland, sc.clientPromptHK, sc.standardAnswer, sc.hint, sc.followUpOnWeak, sc.followUpOnStrong);
    sc.keyPoints.forEach(function (kp) { allTexts.push(kp.label); });
  });
});
NS.Presets.QUICK_PRESETS.forEach(function (p) {
  allTexts.push(p.title, p.tag, p.desc, p.config.backgroundNote || '');
});
var converted = NS.I18n.toSimp(allTexts.join('\n'));
// Spot-check classic Traditional-only characters that should never remain in Simplified output
var forbiddenTC = '萬與專業東絲兩嚴個豐臨為麗舉麼義烏樂習書買亂爭於虧雲亞產親億僅從會偉傳傷體儲兒關興養內冊寫軍農衝決況淨減幾憑擊劃劉則剛創刪別劑勸辦務動勵勞勢區醫協單賣衛卻廠廳歷厲壓參雙發變號聽啟嗎圖團園圍國場壞堅報塊壽夢夠奧奪獎婦媽學實寶審寬賓寫對尋導將專層屆屬歲島嶺師帶幫帳幣幹開異棄張強彈歸當錄從復後總戀懇惡慶態懷愛憂慮慣願戲戰戶護擔擇擁據掃揚擾換損搶擴擺攜攝敵數斷無時曉暫書會條極構標樣檢權機檔橋櫃欄樓橫樹歐殘殼殺氣溝沒漢溫準滿漲潛澤濟灣滅濫營煩燙燈燒熱爛爭爺牆獨獲猶獻現環畫療盡監盤眾稅穩積稱種窮競筆節簽簡籌範籃細紀約紅純紙級紛緊組經結絕統給絡線維綜網緒編緩練緣縮縱績織繞繪繼續繳罰罷義職聯聰聲肅勝臉舉舊與興裝製規視覽親覺觀觸計記訊討設許訴診證評詞詢試話該詳認誕誘語誠誤說誰課調談請諒論諾謀謂講謝謹識譜議讀變讓讚負財責貨貴費貸資貼貿賀賠賢質賦賭賴賺購贈贏贖趕跡轉軟輕載較輔輛輝輩輪輸輯辭辯邊達過運還這進遠連遲適選遺郵鄰鄉針銀銷錯錢錫錦鍵鎖鎮鏡鐘鑑鐵長門閃閉問間虧雙電霧靈靜響頂頃項順須預領頭頻顆題額顏願類顧顯風飄飛飲飽養餘館馬駕駛騙驗騷驅驕驚驟髮魚鮮鳥鳴鶴鷗黃點黨齊齡龍龐龜臺係週僱佈遊佔祇採製衝乾託夥繫鬆汙嚐範藉捨於昇儘併恆啓眾註';
var leaked = [];
var seen = {};
for (var idx = 0; idx < converted.length; idx++) {
  var c = converted.charAt(idx);
  if (forbiddenTC.indexOf(c) !== -1 && !seen[c]) {
    seen[c] = true;
    leaked.push(c);
  }
}
if (leaked.length > 0) {
  print('WARN: Potentially unconverted TC chars after toSimp(): ' + leaked.join(''));
} else {
  print('INFO: Zero common TC chars leaked after toSimp() across entire dataset!');
}
assert(leaked.length === 0, 'No common TC chars leaked in Simplified conversion (leaked: ' + leaked.join('') + ')');

// 9. VoiceEngine unit tests
assert(NS.VoiceEngine && Array.isArray(NS.VoiceEngine.VOICE_LANGS) && NS.VoiceEngine.VOICE_LANGS.length === 3, 'VoiceEngine exposes 3 voice languages');
assert(NS.VoiceEngine.setVoiceLang('zh-CN') === 'zh-CN', 'setVoiceLang accepts zh-CN');
assert(NS.VoiceEngine.setVoiceLang('zh-HK') === 'zh-HK', 'setVoiceLang accepts zh-HK');
assert(NS.VoiceEngine.setVoiceLang('invalid-lang') === 'zh-HK', 'setVoiceLang defaults invalid values to zh-HK');

assert(NS.VoiceEngine.assembleTranscript('', ['你好'], '世界') === '你好世界', 'assembleTranscript combines final + interim with empty base');
assert(NS.VoiceEngine.assembleTranscript('開場：', ['你好，', '請問'], '需要嗎') === '開場： 你好，請問需要嗎', 'assembleTranscript preserves existing base text cleanly');
assert(NS.VoiceEngine.assembleTranscript('已有文字', [], '') === '已有文字', 'assembleTranscript keeps base text when speech empty');

var errPerm = NS.VoiceEngine.describeVoiceError('not-allowed', false);
assert(errPerm.title.indexOf('權限') !== -1 && errPerm.canFallbackToRecorder === false, 'describeVoiceError handles not-allowed');
var errNetNoAI = NS.VoiceEngine.describeVoiceError('network', false);
assert(errNetNoAI.title.indexOf('網路') !== -1 && errNetNoAI.canFallbackToRecorder === false, 'describeVoiceError network without AI key');
var errNetWithAI = NS.VoiceEngine.describeVoiceError('network', true);
assert(errNetWithAI.canFallbackToRecorder === true, 'describeVoiceError network enables recorder fallback with AI key');
var errTimeout = NS.VoiceEngine.describeVoiceError('timeout', true);
assert(errTimeout.title.indexOf('沒有回應') !== -1 && errTimeout.canFallbackToRecorder === true, 'describeVoiceError timeout enables recorder fallback with AI key');
var errAudio = NS.VoiceEngine.describeVoiceError('audio-capture', false);
assert(errAudio.title.indexOf('找不到') !== -1, 'describeVoiceError handles audio-capture');
var errNoSpeech = NS.VoiceEngine.describeVoiceError('no-speech', false);
assert(errNoSpeech.title.indexOf('人聲') !== -1, 'describeVoiceError handles no-speech');
var errUnsup = NS.VoiceEngine.describeVoiceError('unsupported', false);
assert(errUnsup.title.indexOf('不支援') !== -1, 'describeVoiceError handles unsupported');
assert(typeof NS.AIEngine.transcribeAudio === 'function', 'AIEngine exposes transcribeAudio');
assert(NS.VoiceEngine.getAutoSpeak() === true, 'getAutoSpeak defaults to true');
assert(NS.VoiceEngine.setAutoSpeak(false) === false, 'setAutoSpeak updates preference');
assert(NS.VoiceEngine.getAutoSendVoice() === true, 'getAutoSendVoice defaults to true');
assert(NS.VoiceEngine.setAutoSendVoice(false) === false, 'setAutoSendVoice updates preference');
assert(typeof NS.VoiceEngine.getCapabilities === 'function', 'VoiceEngine exposes getCapabilities');
assert(typeof NS.VoiceEngine.speak === 'function' && typeof NS.VoiceEngine.stopSpeaking === 'function', 'VoiceEngine exposes speak/stopSpeaking');
assert(Array.isArray(NS.VoiceEngine.CLIENT_VOICES) && NS.VoiceEngine.CLIENT_VOICES.length === 9, 'VoiceEngine exposes 9 CLIENT_VOICES entries');
assert(NS.VoiceEngine.getClientVoice() === 'auto', 'getClientVoice defaults to auto');
assert(NS.VoiceEngine.setClientVoice('ai:Charon') === 'ai:Charon', 'setClientVoice accepts ai:Charon');
assert(NS.VoiceEngine.setClientVoice('zh-HK-WanLungNeural') === 'zh-HK-WanLungNeural', 'setClientVoice accepts valid neural voice');
assert(NS.VoiceEngine.setClientVoice('invalid-voice') === 'auto', 'setClientVoice falls back to auto on invalid voice');
assert(typeof NS.AIEngine.synthesizeSpeech === 'function', 'AIEngine exposes synthesizeSpeech');
var samplePcm = new Uint8Array([0, 0, 1, 0, 2, 0, 3, 0]);
var wavOut = NS.AIEngine.pcm16ToWavBytes(samplePcm, 24000);
assert(wavOut.length === 44 + samplePcm.length, 'pcm16ToWavBytes produces exact length 44 + PCM');
assert(String.fromCharCode(wavOut[0], wavOut[1], wavOut[2], wavOut[3]) === 'RIFF', 'WAV header starts with RIFF');
assert(String.fromCharCode(wavOut[8], wavOut[9], wavOut[10], wavOut[11]) === 'WAVE', 'WAV header contains WAVE');
var wavView = new DataView(wavOut.buffer);
assert(wavView.getUint32(24, true) === 24000, 'WAV sample rate encoded as 24000');

// Check VoiceEngine error strings convert cleanly to Simplified Chinese
var voiceCopy = [
  errPerm.title, errPerm.detail,
  errNetNoAI.title, errNetNoAI.detail,
  errTimeout.title, errTimeout.detail,
  errAudio.title, errAudio.detail,
  errNoSpeech.title, errNoSpeech.detail,
  errUnsup.title, errUnsup.detail,
  '瀏覽器語音', 'AI 錄音轉文字', '聆聽中・即時辨識', '語音輸入語言',
  '客戶朗讀：開', '客戶朗讀：關', '語音說完自動發送', '停止並轉文字', '本地離線錄音中', '停止朗讀',
  '自動最自然人聲（優先 AI 情感）', 'AI 真人沉穩男聲', 'AI 真人隨和男聲', 'AI 真人自然女聲', 'AI 真人知性女聲',
  '免費標準・粵語男（雲龍）', '免費標準・粵語女（曉曼）', '免費標準・普通話男（雲希）', '免費標準・普通話女（曉曉）',
  'AI 真人情感語音（粵語/普通話）', '合成真人聲...',
  '極速全語音：Gemini 一步聽寫回應 ＋ 分句搶先朗讀',
  '正在聽寫並思考回覆...',
  '客戶心理與即時反應', '自然自由對話・不限輪數', '訓練模式・含提示與心理分析', '考試模式・隱藏提示與心理分析',
  '冷淡', '防備', '疑惑', '思考', '鬆動', '認同', '反感', '客戶感受：', '輪對話'
].join('\n');
var voiceSimp = NS.I18n.toSimp(voiceCopy);
var voiceLeaks = [];
for (var vIdx = 0; vIdx < voiceSimp.length; vIdx++) {
  var vc = voiceSimp.charAt(vIdx);
  if (forbiddenTC.indexOf(vc) !== -1 && voiceLeaks.indexOf(vc) === -1) voiceLeaks.push(vc);
}
assert(voiceLeaks.length === 0, 'VoiceEngine strings convert cleanly to Simplified (leaked: ' + voiceLeaks.join('') + ')');

// 10. Natural free-flow session, Fact Finding reply & live client feeling tests
var freeConfig = Object.assign({}, NS.Presets.QUICK_PRESETS[0].config, { turnCount: 0 });
var freeSess = NS.OfflineEngine.createSession(freeConfig);
assert(freeSess.plan.length >= 10, 'Free-flow dual-module session loads full natural pool (got ' + freeSess.plan.length + ')');
assert(Boolean(freeSess.currentMood && freeSess.currentFeeling), 'Session initializes mood and feeling');
var ffReply = NS.OfflineEngine.processUserReply(freeSess, '陳總您好，請問您家裡現在有幾個小孩？這筆資產預算大概多少、幾年內會用到呢？', false);
assert(ffReply.clientReply.indexOf('已婚') !== -1 || ffReply.clientReply.indexOf('500') !== -1, 'Offline engine answers Fact Finding questions naturally from persona');
assert(Boolean(ffReply.mood && ffReply.feeling), 'processUserReply returns live mood & feeling');
assert(typeof NS.OfflineEngine.checkGlobalRedFlags === 'function', 'OfflineEngine exposes checkGlobalRedFlags');
assert(NS.OfflineEngine.checkGlobalRedFlags('沒問題我可以私下返佣給你').length > 0, 'checkGlobalRedFlags catches rebate promise');
assert(NS.OfflineEngine.checkGlobalRedFlags('香港保險公司前十大非常穩健').length === 0, 'checkGlobalRedFlags ignores clean reply');
assert(typeof NS.AIEngine.generateOpeningTurn === 'function', 'AIEngine exposes generateOpeningTurn');
assert(typeof NS.AIEngine.sendVoiceTurn === 'function', 'AIEngine exposes sendVoiceTurn');

// 11. Sentence-chunked TTS splitter tests
var shortChunks = NS.VoiceEngine.splitSentencesForTTS('好呀，咁你講啦。');
assert(shortChunks.length === 1, 'Short utterance stays single TTS chunk');
var multiChunks = NS.VoiceEngine.splitSentencesForTTS('先說好，我對這類產品一向比較謹慎。你剛才提到匠心傳承二從第六年開始每年可以提百分之七。這些收益全部都是白紙黑字保證的嗎？');
assert(multiChunks.length === 3, 'Multi-sentence text splits into 3 chunks (got ' + multiChunks.length + ')');
var mergedShort = NS.VoiceEngine.splitSentencesForTTS('嗯。對。但實際上我還是覺得香港銀行定存更穩當，你怎麼說？');
assert(mergedShort.length <= 2 && mergedShort[0].length >= 8, 'Tiny leading fragments merge cleanly');
var manyChunks = NS.VoiceEngine.splitSentencesForTTS('第一句夠長了喔。第二句也夠長了喔。第三句還是夠長了喔。第四句也超過八個字。第五句超過八個字。第六句超過八個字。');
assert(manyChunks.length === 4, 'splitSentencesForTTS caps to max 4 chunks (got ' + manyChunks.length + ')');

// 12. LiveEngine (Gemini Live API) & Hands-Free Auto-VAD unit tests
assert(NS.LiveEngine && Array.isArray(NS.LiveEngine.LIVE_MODELS) && NS.LiveEngine.LIVE_MODELS.length >= 2, 'LiveEngine exposes LIVE_MODELS');
assert(typeof NS.LiveEngine.isSupported === 'function' && NS.LiveEngine.isSupported() === false, 'LiveEngine.isSupported returns false without Gemini key/WebSocket');
assert(NS.VoiceEngine.getHandsFreeMode() === false, 'getHandsFreeMode defaults to false');
assert(NS.VoiceEngine.setHandsFreeMode(true) === true, 'setHandsFreeMode accepts true');
assert(NS.VoiceEngine.setHandsFreeMode(false) === false, 'setHandsFreeMode accepts false');
assert(typeof NS.VoiceEngine.acquireMicStream === 'function' && typeof NS.VoiceEngine.setStreamEnabled === 'function', 'VoiceEngine exports shared mic helpers');

// Voice resolution
assert(NS.LiveEngine.resolveVoiceName('ai:Puck', '陳總') === 'Puck', 'resolveVoiceName honors explicit ai:Puck');
assert(NS.LiveEngine.resolveVoiceName('auto', '林小姐') === 'Aoede', 'resolveVoiceName maps female name to Aoede');
assert(NS.LiveEngine.resolveVoiceName('auto', '陳總') === 'Charon', 'resolveVoiceName maps male name to Charon');

// Downsample 48kHz -> 16kHz + clamping
var src48 = new Float32Array(480);
for (var si = 0; si < src48.length; si++) {
  src48[si] = 0.5;
}
src48[0] = 2.0; // clamp > 1
src48[1] = 2.0;
src48[2] = 2.0;
var pcm16 = NS.LiveEngine.downsampleTo16kPcm16(src48, 48000);
assert(pcm16.length === 160, 'downsampleTo16kPcm16 480 @ 48kHz -> 160 @ 16kHz (got ' + pcm16.length + ')');
assert(pcm16[0] === 32767, 'downsampleTo16kPcm16 clamps positive overflow to 32767');
assert(Math.abs(pcm16[10] - 16384) <= 2, 'downsampleTo16kPcm16 preserves 0.5 amplitude (~16384, got ' + pcm16[10] + ')');

// Base64 Int16 <-> Float32 round-trip (works in JSC without btoa/atob!)
var roundB64 = NS.LiveEngine.int16ToBase64(pcm16);
assert(typeof roundB64 === 'string' && roundB64.length > 20, 'int16ToBase64 returns non-empty base64 string');
var roundF32 = NS.LiveEngine.pcm16Base64ToFloat32(roundB64);
assert(roundF32.length === pcm16.length, 'pcm16Base64ToFloat32 preserves sample count');
assert(Math.abs(roundF32[10] - 0.5) < 0.002, 'PCM16 base64 round-trip matches 0.5 (got ' + roundF32[10] + ')');

// Setup payload structure
var liveSessObj = NS.OfflineEngine.createSession(NS.Presets.QUICK_PRESETS[0].config);
var setupPayload = NS.LiveEngine.buildSetupPayload(liveSessObj, { uiLang: 'zh-TW', voicePref: 'ai:Kore' });
assert(setupPayload && setupPayload.setup && setupPayload.setup.model === NS.LiveEngine.LIVE_MODELS[0], 'buildSetupPayload sets primary Live model');
assert(setupPayload.setup.generationConfig.responseModalities[0] === 'AUDIO', 'buildSetupPayload requests AUDIO modality');
assert(setupPayload.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName === 'Kore', 'buildSetupPayload sets chosen voiceName');
assert(typeof setupPayload.setup.inputAudioTranscription === 'object' && typeof setupPayload.setup.outputAudioTranscription === 'object', 'buildSetupPayload enables input & output transcriptions');
assert(setupPayload.setup.systemInstruction.parts[0].text.indexOf(liveSessObj.primaryModule.name) !== -1, 'buildSetupPayload embeds Harbour Finance product knowledge');

// Check all new Live Call / Hands-Free UI strings convert cleanly to Simplified Chinese
var liveCopy = [
  '支援零延遲真人語音通話',
  '真人即時通話',
  '通話中・結束',
  '自動最速真人聲（推薦）',
  '免按鍵連續對談（自動偵測說完停頓）',
  '已就緒：可點右上「真人即時通話」享零延遲雙工語音',
  '正在接通零延遲真人語音通話...',
  '客戶說話中（隨時開口即可打斷）',
  '已靜音・通話保持中',
  '通話中・直接開口講話（可隨時打斷）',
  '取消靜音',
  '靜音',
  '結束通話',
  '掛斷並評分',
  '請先在右上角填入 Gemini API Key 以啟用零延遲真人通話（或勾選下方「免按鍵連續對談」使用離線連續語音）',
  '偵測到說完停頓，自動辨識中...',
  '正在進行真人即時通話，直接開口講話即可',
  '已開啟免按鍵連續對談（客戶講完會自動接聽）',
  '已關閉免按鍵連續對談',
  '即時通話連線中斷',
  '無法取得麥克風權限'
].join('\n');
var liveSimp = NS.I18n.toSimp(liveCopy);
var liveLeaks = [];
for (var lIdx = 0; lIdx < liveSimp.length; lIdx++) {
  var lc = liveSimp.charAt(lIdx);
  if (forbiddenTC.indexOf(lc) !== -1 && liveLeaks.indexOf(lc) === -1) liveLeaks.push(lc);
}
assert(liveLeaks.length === 0, 'LiveEngine UI strings convert cleanly to Simplified (leaked: ' + liveLeaks.join('') + ')');

// 13. Role Selector & LiveEngine Role-Lock / Handoff regression tests
assert(Array.isArray(NS.Presets.USER_ROLES) && NS.Presets.USER_ROLES.length === 2, 'Presets.USER_ROLES has 2 roles (agent, client)');
assert(NS.Presets.USER_ROLES[0].id === 'agent' && NS.Presets.USER_ROLES[1].id === 'client', 'USER_ROLES ids are agent and client');

// Agent mode (AI = 客戶, User = 業務員): must lock role and NOT leak full salesperson aiReferenceText
var agentSess = NS.OfflineEngine.createSession(Object.assign({}, NS.Presets.QUICK_PRESETS[0].config, { userRole: 'agent' }));
var agentSetup = NS.LiveEngine.buildSetupPayload(agentSess, { uiLang: 'zh-TW', voicePref: 'auto' });
var agentPrompt = agentSetup.setup.systemInstruction.parts[0].text;
assert(agentPrompt.indexOf('絕對禁止互換角色') !== -1 && agentPrompt.indexOf('買方客戶') !== -1, 'Agent mode Live prompt locks AI as buyer client');
assert(agentPrompt.indexOf('嚴格禁止你變成業務員') !== -1, 'Agent mode Live prompt forbids turning into salesperson');
assert(agentPrompt.indexOf(agentSess.primaryModule.aiReferenceText.slice(0, 30)) === -1, 'Agent mode Live prompt does NOT inject salesperson playbook aiReferenceText');

// Client mode (AI = 港灣資深業務員, User = 客戶): must lock role and INCLUDE full playbook
var clientSess = NS.OfflineEngine.createSession(Object.assign({}, NS.Presets.QUICK_PRESETS[0].config, { userRole: 'client' }));
var clientSetup = NS.LiveEngine.buildSetupPayload(clientSess, { uiLang: 'zh-TW', voicePref: 'auto' });
var clientPrompt = clientSetup.setup.systemInstruction.parts[0].text;
assert(clientPrompt.indexOf('MDRT') !== -1 && clientPrompt.indexOf('資深業務員示範模式') !== -1, 'Client mode Live prompt locks AI as MDRT advisor');
assert(clientPrompt.indexOf(clientSess.primaryModule.aiReferenceText.slice(0, 30)) !== -1, 'Client mode Live prompt includes Harbour Finance playbook');

// Handoff payload regression tests: NEVER label prior client message as "我（客戶）" inside role='user'!
var openerOnlySess = NS.OfflineEngine.createSession(Object.assign({}, NS.Presets.QUICK_PRESETS[0].config, { userRole: 'agent' }));
openerOnlySess.messages = [{ role: 'client', content: '先說好，我對這類產品一向比較謹慎。' }];
var openerHandoff = NS.LiveEngine.buildHandoffPayload(openerOnlySess);
assert(openerHandoff.clientContent.turnComplete === false, 'Handoff with only AI opener sets turnComplete=false so AI listens');
assert(openerHandoff.clientContent.turns.some(function (t) { return t.role === 'model' && t.parts[0].text.indexOf('一向比較謹慎') !== -1; }), 'AI opener sits under role=model');
assert(JSON.stringify(openerHandoff).indexOf('我（客戶）') === -1, 'Handoff NEVER puts 我（客戶） in payload');

var multiTurnSess = NS.OfflineEngine.createSession(Object.assign({}, NS.Presets.QUICK_PRESETS[0].config, { userRole: 'agent' }));
multiTurnSess.messages = [
  { role: 'client', content: '你們這家公司穩不穩陣？' },
  { role: 'user', content: '周大福人壽背景非常穩健。' }
];
var multiHandoff = NS.LiveEngine.buildHandoffPayload(multiTurnSess);
assert(multiHandoff.clientContent.turnComplete === true, 'Handoff ending with user message sets turnComplete=true');
assert(multiHandoff.clientContent.turns[multiHandoff.clientContent.turns.length - 1].role === 'user', 'Last turn is genuine user role');
assert(multiHandoff.clientContent.turns[multiHandoff.clientContent.turns.length - 2].role === 'model', 'Prior AI line is genuine model role');

// OfflineEngine client-role demo mode
var demoSess = NS.OfflineEngine.createSession(Object.assign({}, NS.Presets.QUICK_PRESETS[0].config, { userRole: 'client' }));
var demoOpener = NS.OfflineEngine.getOpeningMessage(demoSess);
assert(demoOpener.indexOf('港灣家族辦公室') !== -1, 'Offline client-role opener greets as Harbour Finance advisor');
var demoRes = NS.OfflineEngine.processUserReply(demoSess, '聽說周大福關店了，你們穩不穩？', false);
assert(demoRes.clientReply && demoRes.clientReply.length > 20, 'Offline client-role returns playbook demo answer');

// Simplified conversion check for all new role UI copy
var roleCopy = [
  '角色分配（你是誰 / 電腦是誰）',
  '我是業務員 ｜ 電腦扮客戶',
  '我是客戶 ｜ 電腦扮資深業務員',
  '你：業務員 ⇄ AI：客戶',
  '你：客戶 ⇄ AI：業務員',
  '點擊切換你與電腦的角色',
  '實戰考評模式：你扮演港灣業務員解答疑問，電腦扮演客戶並於結束後為你評分。',
  '觀摩示範模式：你扮演客戶提出刁鑽異議，電腦扮演港灣 MDRT 資深顧問即時示範標準話術。',
  '港灣資深業務員（AI）',
  '客戶（你・',
  '港灣業務員說話中（隨時開口即可打斷）',
  '已切換角色：你是客戶，AI 扮演港灣資深業務員',
  '已切換角色：你是業務員，AI 扮演客戶',
  '輸入你作為客戶的提問或異議'
].join('\n');
var roleSimp = NS.I18n.toSimp(roleCopy);
var roleLeaks = [];
for (var rIdx = 0; rIdx < roleSimp.length; rIdx++) {
  var rc = roleSimp.charAt(rIdx);
  if (forbiddenTC.indexOf(rc) !== -1 && roleLeaks.indexOf(rc) === -1) roleLeaks.push(rc);
}
assert(roleLeaks.length === 0, 'Role selector UI strings convert cleanly to Simplified (leaked: ' + roleLeaks.join('') + ')');

// 14. Standby-Before-Start session flag & UI copy check
assert(agentSess.started === false, 'New session starts in standby (started === false)');
var readyCopy = [
  '進入模擬對話室',
  '全部欄位皆可自由組合，設定完成後按下「進入模擬對話室」。',
  '準備就緒・尚未開始',
  '請先確認上方設定，再按下開始',
  '你可以先在上方調整「角色分配、客戶人聲、朗讀開關」與下方「免按鍵連續對談」，全部設定好後再選擇開始方式：',
  '開始模擬對話',
  '開始真人即時通話',
  '準備中（待開始）',
  '請先確認上方設定，並點擊中央「開始模擬對話」或「開始真人即時通話」...',
  '請先點擊「開始模擬對話」正式開始',
  '朗讀：開',
  '朗讀：關',
  '免按鍵：開',
  '免按鍵：關'
].join('\n');
var readySimp = NS.I18n.toSimp(readyCopy);
var readyLeaks = [];
for (var rdIdx = 0; rdIdx < readySimp.length; rdIdx++) {
  var rdc = readySimp.charAt(rdIdx);
  if (forbiddenTC.indexOf(rdc) !== -1 && readyLeaks.indexOf(rdc) === -1) readyLeaks.push(rdc);
}
assert(readyLeaks.length === 0, 'Standby Ready Card UI strings convert cleanly to Simplified (leaked: ' + readyLeaks.join('') + ')');

// 15. Photorealistic Avatars & Lip-Sync Engine tests
assert(NS.Avatars && Array.isArray(NS.Avatars.AVATARS) && NS.Avatars.AVATARS.length === 6, 'Avatars exposes 6 photorealistic avatars');
NS.Avatars.AVATARS.forEach(function (av) {
  assert(Boolean(av.id && av.label && av.closedSrc && av.openSrc && av.bgSrc && av.fgSrc), 'Avatar layered schema valid: ' + av.id);
  assert(av.mouth && av.mouth.x > 0 && av.mouth.x < 1 && av.mouth.y > 0 && av.mouth.y < 1 && av.mouth.rx > 0 && av.mouth.ry > 0, 'Avatar mouth box valid: ' + av.id);
  assert(av.brows && av.brows.x > 0 && av.brows.x < 1 && av.brows.y > 0 && av.brows.y < 1 && av.brows.rx > 0 && av.brows.ry > 0, 'Avatar brows box valid: ' + av.id);
  if (av.eyes) {
    assert(av.eyes.x > 0 && av.eyes.x < 1 && av.eyes.y > 0 && av.eyes.y < 1, 'Avatar eyes box valid: ' + av.id);
  }
});
NS.Presets.BACKGROUNDS.forEach(function (bg) {
  var defId = NS.Avatars.getDefaultAvatarForBackground(bg.id);
  assert(Boolean(NS.Avatars.getAvatar(defId)), 'Default avatar maps cleanly for background: ' + bg.id);
});
var envAttack = NS.AvatarEngine.smoothAudioEnvelope(0, 1, 32);
var envDecay = NS.AvatarEngine.smoothAudioEnvelope(1, 0, 32);
assert(envAttack > 0.60 && envAttack < 0.78, 'smoothAudioEnvelope crisp attack (~28ms tau, got ' + envAttack.toFixed(3) + ')');
assert((1 - envDecay) < envAttack, 'smoothAudioEnvelope decays slower than attack');
assert(NS.AvatarEngine.computeBlinkAlpha(0, 155) === 0, 'Blink alpha 0 at start');
assert(NS.AvatarEngine.computeBlinkAlpha(155, 155) === 0, 'Blink alpha 0 at end');
assert(NS.AvatarEngine.computeBlinkAlpha(77.5, 155) > 0.99, 'Blink alpha ~1 at midpoint');
['冷淡', '防備', '疑惑', '思考', '鬆動', '認同', '反感', '專業回應'].forEach(function (m) {
  var cfg = NS.AvatarEngine.getMoodVisualConfig(m);
  assert(typeof cfg.tiltDeg === 'number' && Boolean(cfg.ringColor), 'Mood visual config valid for: ' + m);
});
assert(typeof NS.VoiceEngine.setAudioLevelListener === 'function', 'VoiceEngine exposes setAudioLevelListener');

var avatarCopy = [
  '選擇客戶真人形象（支援口型同步與表情）',
  '切換形象',
  '說話中',
  '視訊通話中',
  '在線傾聽中',
  '待命中',
  '已切換客戶形象',
  '正在載入真人形象...',
  'MDRT 示範顧問',
  '陳總・沉穩企業家',
  '林小姐・知性年輕媽媽',
  '張總監・金融科技高管',
  '周先生・香港中環白領',
  '王太太・優雅準退休女士',
  '李總・高淨值投資人'
].join('\n');
var avatarSimp = NS.I18n.toSimp(avatarCopy);
var avatarLeaks = [];
for (var aIdx = 0; aIdx < avatarSimp.length; aIdx++) {
  var ac = avatarSimp.charAt(aIdx);
  if (forbiddenTC.indexOf(ac) !== -1 && avatarLeaks.indexOf(ac) === -1) avatarLeaks.push(ac);
}
assert(avatarLeaks.length === 0, 'Avatar UI strings convert cleanly to Simplified (leaked: ' + avatarLeaks.join('') + ')');

// 16. Gender-Aware Voice Sync & Reactive Listening tests
assert(NS.VoiceEngine.matchVoiceToGender('auto', 'f') === 'auto', 'matchVoiceToGender keeps auto');
assert(NS.VoiceEngine.matchVoiceToGender('zh-HK-WanLungNeural', 'f') === 'zh-HK-HiuMaanNeural', 'matchVoiceToGender flips HK male->female');
assert(NS.VoiceEngine.matchVoiceToGender('zh-CN-YunxiNeural', 'f') === 'zh-CN-XiaoxiaoNeural', 'matchVoiceToGender flips CN male->female');
assert(NS.VoiceEngine.matchVoiceToGender('ai:Charon', 'f') === 'ai:Aoede', 'matchVoiceToGender flips AI Charon->Aoede');
assert(NS.VoiceEngine.matchVoiceToGender('ai:Puck', 'f') === 'ai:Kore', 'matchVoiceToGender flips AI Puck->Kore');
assert(NS.VoiceEngine.matchVoiceToGender('zh-HK-HiuMaanNeural', 'm') === 'zh-HK-WanLungNeural', 'matchVoiceToGender flips HK female->male');
assert(NS.VoiceEngine.matchVoiceToGender('zh-CN-XiaoxiaoNeural', 'm') === 'zh-CN-YunxiNeural', 'matchVoiceToGender flips CN female->male');
assert(NS.VoiceEngine.matchVoiceToGender('ai:Aoede', 'm') === 'ai:Charon', 'matchVoiceToGender flips AI Aoede->Charon');
assert(NS.LiveEngine.resolveVoiceName('auto', '陳總', 'agent', 'f') === 'Aoede', 'LiveEngine.resolveVoiceName prioritizes avatar gender f over male name');
assert(NS.LiveEngine.resolveVoiceName('auto', '林小姐', 'agent', 'm') === 'Charon', 'LiveEngine.resolveVoiceName prioritizes avatar gender m over female name');
var femOverrideSess = NS.OfflineEngine.createSession(Object.assign({}, NS.Presets.QUICK_PRESETS[0].config, { clientName: '陳總', avatarId: 'mom_f' }));
var femOverrideSetup = NS.LiveEngine.buildSetupPayload(femOverrideSess, { uiLang: 'zh-TW', voicePref: 'auto' });
assert(femOverrideSetup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName === 'Aoede', 'buildSetupPayload picks Aoede when avatarId=mom_f even if clientName=陳總');
var dummyCtrl = NS.AvatarEngine.createController(null);
assert(typeof dummyCtrl.setUserSpeaking === 'function', 'AvatarEngine controller exposes setUserSpeaking');
var gToastCopy = NS.I18n.toSimp('已切換為女性形象與女聲\n已切換為男性形象與男聲');
assert(gToastCopy.indexOf('已切换为女性形象与女声') !== -1 && gToastCopy.indexOf('已切换为男性形象与男声') !== -1, 'Gender switch toasts convert cleanly to Simplified');

// 17. Long-speech stability: LiveEngine compression, resumption & transcript sanitization
var longSetup = NS.LiveEngine.buildSetupPayload(femOverrideSess, { uiLang: 'zh-TW', voicePref: 'auto' });
assert(Boolean(longSetup.setup.contextWindowCompression && longSetup.setup.contextWindowCompression.slidingWindow), 'Live setup enables contextWindowCompression.slidingWindow');
assert(typeof longSetup.setup.sessionResumption === 'object', 'Live setup enables sessionResumption');
var resumeSetup = NS.LiveEngine.buildSetupPayload(femOverrideSess, { uiLang: 'zh-TW', voicePref: 'auto', resumptionHandle: 'handle_abc123' });
assert(resumeSetup.setup.sessionResumption.handle === 'handle_abc123', 'Live setup passes resumptionHandle');
var minSetup = NS.LiveEngine.buildSetupPayload(femOverrideSess, { uiLang: 'zh-TW', voicePref: 'auto', minimalSetup: true });
assert(minSetup.setup.contextWindowCompression === undefined && minSetup.setup.sessionResumption === undefined, 'minimalSetup omits optional compression/resumption fields');
assert(typeof NS.LiveEngine.sanitizeLiveTranscript === 'function', 'LiveEngine exposes sanitizeLiveTranscript');
assert(NS.LiveEngine.sanitizeLiveTranscript('你好<noise>\uFFFD港灣金融[music]！') === '你好港灣金融！', 'sanitizeLiveTranscript strips noise/music/replacement artifacts');
assert(NS.LiveEngine.sanitizeLiveTranscript('謝謝謝謝謝謝謝謝謝謝周大福') === '謝謝周大福', 'sanitizeLiveTranscript collapses runaway phrase loop');
assert(NS.LiveEngine.sanitizeLiveTranscript('啊啊啊啊啊啊啊穩陣') === '啊啊穩陣', 'sanitizeLiveTranscript collapses runaway char loop');

// 18. Mode-Lock & Live VAD Tuning checks
assert(agentSess.conversationMode === null, 'New session starts with conversationMode === null');
assert(longSetup.setup.realtimeInputConfig && longSetup.setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs === 1400, 'Live setup tunes server VAD silenceDurationMs=1400');
assert(minSetup.setup.realtimeInputConfig === undefined, 'minimalSetup omits realtimeInputConfig');
var lockCopy = [
  '開始輪流語音／文字對話（適合長段發言）',
  '開始真人即時通話（零延遲真人原聲）',
  '開始後本輪將鎖定所選模式與角色，避免中途誤切換；結束本輪對話後即可重新選擇。',
  '輪流對話模式',
  '真人即時通話模式',
  '本輪對話進行中，角色與模式已鎖定；請先結束本輪對話後再切換',
  '本輪已鎖定「輪流語音／文字模式」，請先結束本輪對話後再切換模式',
  '目前已在真人即時通話模式中；請點擊「結束本輪並評分」結束本輪',
  '即時通話連線已中斷（本輪仍鎖定真人通話模式，不會變成機器朗讀）',
  '重新連線',
  '結束本輪並評分'
].join('\n');
var lockSimp = NS.I18n.toSimp(lockCopy);
var lockLeaks = [];
for (var lkIdx = 0; lkIdx < lockSimp.length; lkIdx++) {
  var lkc = lockSimp.charAt(lkIdx);
  if (forbiddenTC.indexOf(lkc) !== -1 && lockLeaks.indexOf(lkc) === -1) lockLeaks.push(lkc);
}
assert(lockLeaks.length === 0, 'Mode-lock UI strings convert cleanly to Simplified (leaked: ' + lockLeaks.join('') + ')');

// 19. Real human voice default & zero robotic fallback UI copy check
assert(NS.VoiceEngine.CLIENT_VOICES[0].id === 'auto' && NS.VoiceEngine.CLIENT_VOICES[0].label.indexOf('AI 真人') !== -1, 'Default client voice prioritizes AI real human voice');
var humanCopy = [
  '自動真人發聲（優先 AI 真人情感聲）',
  '真人語音暫無法連線（已停用機器人聲），請點訊息旁「朗讀」重試',
  '已就緒：可選擇「輪流 AI 真人聲」或「零延遲即時通話」',
  '輪流模式已啟用：AI 真人情感發聲（已停用機器聲）',
  '真人神經語音已就緒（已停用機器聲）',
  '提示：填入 AI Key 或啟動本地伺服器可啟用真人發聲'
].join('\n');
var humanSimp = NS.I18n.toSimp(humanCopy);
var humanLeaks = [];
for (var hmIdx = 0; hmIdx < humanSimp.length; hmIdx++) {
  var hmc = humanSimp.charAt(hmIdx);
  if (forbiddenTC.indexOf(hmc) !== -1 && humanLeaks.indexOf(hmc) === -1) humanLeaks.push(hmc);
}
assert(humanLeaks.length === 0, 'Real human voice UI strings convert cleanly to Simplified (leaked: ' + humanLeaks.join('') + ')');

// 20. Direct-speaker playback helpers (unlockAudio & passive envelope extraction)
assert(typeof NS.VoiceEngine.unlockAudio === 'function', 'VoiceEngine exposes unlockAudio');
assert(typeof NS.VoiceEngine.extractAudioEnvelopeFromSamples === 'function', 'VoiceEngine exposes extractAudioEnvelopeFromSamples');
var srTest = 16000;
var sigTest = new Float32Array(srTest * 0.75); // 0.5s sine wave + 0.25s silence
for (var st = 0; st < srTest * 0.5; st++) {
  sigTest[st] = 0.6 * Math.sin(2 * Math.PI * 300 * st / srTest);
}
var envObj = NS.VoiceEngine.extractAudioEnvelopeFromSamples(sigTest, srTest, 60);
assert(envObj.fps === 60 && envObj.energy.length === 45, 'extractAudioEnvelopeFromSamples returns 45 frames for 0.75s @ 60fps (got ' + envObj.energy.length + ')');
assert(envObj.energy[10] > 0.5, 'Speech segment energy > 0.5 (got ' + envObj.energy[10].toFixed(3) + ')');
assert(envObj.energy[40] === 0, 'Silent segment energy === 0 (got ' + envObj.energy[40].toFixed(3) + ')');

// 21. Web Audio diagnostics (computeAudioStats, playTestTone) & v19 i18n check
assert(typeof NS.VoiceEngine.computeAudioStats === 'function', 'VoiceEngine exposes computeAudioStats');
assert(typeof NS.VoiceEngine.playTestTone === 'function', 'VoiceEngine exposes playTestTone');
var zeroStats = NS.VoiceEngine.computeAudioStats(new Float32Array(128));
assert(zeroStats.rms === 0 && zeroStats.peak === 0, 'computeAudioStats returns 0 for silent array');
var sineStats = NS.VoiceEngine.computeAudioStats(sigTest.subarray(0, srTest * 0.5));
assert(sineStats.rms > 0.3 && sineStats.peak > 0.5, 'computeAudioStats returns expected RMS/peak for sine wave (rms=' + sineStats.rms.toFixed(3) + ')');
var toneRes = NS.VoiceEngine.playTestTone();
assert(toneRes && toneRes.ok === false, 'playTestTone safely reports unavailable in headless JSC');
var v19Copy = [
  '測試聲音',
  '已發出提示音，正在測試真人語音...',
  '正在測試真人語音...',
  '✓ 測試成功：已播放提示音與真人聲',
  '瀏覽器攔截自動播放，請再點一次「測試聲音」按鈕',
  '測試音軌為靜音，請檢查系統輸出裝置與音量',
  '真人語音測試失敗',
  '語音音軌為靜音，請檢查網路或切換其他真人聲後重試',
  '偵測到系統已更新，請按 Cmd+Shift+R 重新整理頁面'
].join('\n');
var v19Simp = NS.I18n.toSimp(v19Copy);
var v19Leaks = [];
for (var v19i = 0; v19i < v19Simp.length; v19i++) {
  var v19c = v19Simp.charAt(v19i);
  if (forbiddenTC.indexOf(v19c) !== -1 && v19Leaks.indexOf(v19c) === -1) v19Leaks.push(v19c);
}
assert(v19Leaks.length === 0, 'v19 audio test UI strings convert cleanly to Simplified (leaked: ' + v19Leaks.join('') + ')');

// 22. v20 cross-origin local server discovery & 429 guidance i18n check
assert(typeof NS.VoiceEngine.getLocalApiBase === 'function', 'VoiceEngine exposes getLocalApiBase');
var v20Copy = 'Gemini 語音配額已滿（429），請開啟 http://localhost:8765/index.html 或雙擊「啟動練習.command」啟用免費無限真人語音';
var v20Simp = NS.I18n.toSimp(v20Copy);
var v20Leaks = [];
for (var v20i = 0; v20i < v20Simp.length; v20i++) {
  var v20c = v20Simp.charAt(v20i);
  if (forbiddenTC.indexOf(v20c) !== -1 && v20Leaks.indexOf(v20c) === -1) v20Leaks.push(v20c);
}
assert(v20Leaks.length === 0, 'v20 429 guidance string converts cleanly to Simplified (leaked: ' + v20Leaks.join('') + ')');

// 23. v21 custom client background resolver, offline discovery, Live prompt & i18n check
assert(NS.Presets.CUSTOM_BACKGROUND_ID === '__custom__', 'Presets exposes CUSTOM_BACKGROUND_ID');
assert(typeof NS.Presets.resolveBackground === 'function', 'Presets exposes resolveBackground');
var customCfg = {
  clientName: '劉太',
  attitude: 'hesitant',
  interest: 'medium',
  background: NS.Presets.CUSTOM_BACKGROUND_ID,
  customBackground: {
    label: '跨境電商創辦人',
    age: '38',
    family: '已婚，一子一女讀國際學校',
    assets: '可配置美金 40 萬',
    painPoint: '擔心企業風險隔離與分紅實現率',
    health: '體檢有輕微甲狀腺結節',
    existingCover: '正比較友邦與銀行定存',
    residencyFunds: '內地居民，已有香港銀行戶口',
    defaultNameMainland: '劉太',
    gender: 'f'
  },
  dialect: 'mainland',
  primaryModule: 'guard168',
  secondaryModule: '',
  mode: 'training'
};
var resolvedCustom = NS.Presets.resolveBackground(customCfg);
assert(resolvedCustom.label === '跨境電商創辦人' && resolvedCustom.age === '38' && resolvedCustom.gender === 'f', 'resolveBackground preserves custom core & gender fields');
assert(resolvedCustom.health.indexOf('甲狀腺') !== -1 && resolvedCustom.existingCover.indexOf('友邦') !== -1 && resolvedCustom.residencyFunds.indexOf('香港銀行戶口') !== -1, 'resolveBackground preserves custom advanced fields');

var customSession = NS.OfflineEngine.createSession(customCfg);
assert(customSession.background.label === '跨境電商創辦人', 'OfflineEngine.createSession attaches resolved custom background');
var discHealth = NS.OfflineEngine.detectDiscoveryReply('您平時健康和體檢狀況怎麼樣？有甲狀腺結節嗎？', customSession);
assert(discHealth.indexOf('甲狀腺') !== -1, 'detectDiscoveryReply responds with custom health field');
var discCover = NS.OfflineEngine.detectDiscoveryReply('您現有保單和友邦有對比過嗎？', customSession);
assert(discCover.indexOf('友邦') !== -1, 'detectDiscoveryReply responds with custom existingCover field');
var discRes = NS.OfflineEngine.detectDiscoveryReply('您的身份和香港戶口資金方便嗎？', customSession);
assert(discRes.indexOf('香港銀行戶口') !== -1, 'detectDiscoveryReply responds with custom residencyFunds field');

var customLivePrompt = NS.LiveEngine.buildLiveSystemPrompt(customSession, 'zh-TW');
assert(customLivePrompt.indexOf('跨境電商創辦人') !== -1 && customLivePrompt.indexOf('38 歲') !== -1, 'Live prompt injects custom label and age');
assert(customLivePrompt.indexOf('甲狀腺結節') !== -1 && customLivePrompt.indexOf('友邦') !== -1 && customLivePrompt.indexOf('香港銀行戶口') !== -1, 'Live prompt injects custom advanced fields');

var v21Copy = [
  '內建常見客戶背景',
  '我的自訂客戶背景',
  '自訂客戶背景（手動輸入）',
  '編輯此背景',
  '刪除',
  '自訂客戶背景設定',
  '填寫後會同步套用到離線模擬、AI 輪流對話、真人即時通話與評分報告',
  '臨時使用或儲存為常用選項',
  '背景名稱／職業身份 *',
  '年齡（選填）',
  '家庭狀況',
  '資產與預算狀況',
  '核心痛點與主要顧慮',
  '進階實戰條件（選填：健康核保、競品對比、身份資金、預設稱呼與性別）',
  '健康與核保狀況',
  '現有保障／正在比較的競品',
  '資金與身份背景',
  '預設稱呼',
  '預設性別（連動頭像與男／女聲）',
  '男性（連動男聲）',
  '女性（連動女聲）',
  '不儲存也可直接點下方「進入模擬對話室」臨時套用',
  '取消編輯',
  '儲存為可重用背景選項',
  '更新此自訂背景',
  '請先輸入「背景名稱／職業身份」',
  '已儲存自訂客戶背景，之後可直接於選單選用！',
  '已更新自訂客戶背景！',
  '確定要刪除自訂背景「',
  '已刪除該自訂客戶背景'
].join('\n');
var v21Simp = NS.I18n.toSimp(v21Copy);
var v21Leaks = [];
for (var v21i = 0; v21i < v21Simp.length; v21i++) {
  var v21c = v21Simp.charAt(v21i);
  if (forbiddenTC.indexOf(v21c) !== -1 && v21Leaks.indexOf(v21c) === -1) v21Leaks.push(v21c);
}
assert(v21Leaks.length === 0, 'v21 custom background UI strings convert cleanly to Simplified (leaked: ' + v21Leaks.join('') + ')');

// 24. v23 Shared Case Library, ranking, AI/Live prompt injection & i18n check
assert(Boolean(NS.CaseLibrary), 'CaseLibrary module loaded');
assert(typeof NS.VoiceEngine.transcribeAudioFile === 'function', 'VoiceEngine exposes transcribeAudioFile');
assert(typeof NS.AIEngine.structureCaseFromTranscript === 'function', 'AIEngine exposes structureCaseFromTranscript');

NS.CaseLibrary.saveCase({
  id: 'qa_case_ctf',
  title: '周大福品牌疑慮破冰案例',
  author: '陳顧問',
  moduleId: 'ctf_brand',
  clientType: '傳統民企老闆',
  sourceType: 'audio_file',
  keyQuote: '集團地產波動與獨立受監管的周大福人壽風險隔離',
  content: '先前遇過同樣看到新聞的製造業老闆，用保監局償付率與股東背景 2 分鐘說明後順利簽單。',
  tags: ['關店新聞', '償付能力'],
  enabled: true
});
NS.CaseLibrary.saveCase({
  id: 'qa_case_all',
  title: '通用資產隔離比喻案例',
  moduleId: 'all',
  keyQuote: '別把所有雞蛋放同一個籃子',
  content: '跨模組通用的風險分散案例。',
  enabled: true
});
NS.CaseLibrary.saveCase({
  id: 'qa_case_disabled',
  title: '已停用案例不應出現',
  moduleId: 'ctf_brand',
  content: '這條應該被過濾掉。',
  enabled: false
});

var ctfSession = NS.OfflineEngine.createSession({
  clientName: '陳總',
  attitude: 'skeptical',
  interest: 'low',
  background: 'entrepreneur',
  dialect: 'mainland',
  primaryModule: 'ctf_brand',
  secondaryModule: '',
  mode: 'training',
  userRole: 'client'
});
var matchedCases = NS.CaseLibrary.getRelevantCases(ctfSession, 5);
assert(matchedCases.length >= 2 && matchedCases[0].id === 'qa_case_ctf', 'CaseLibrary ranks primary module match first');
assert(!matchedCases.some(function (c) { return c.id === 'qa_case_disabled'; }), 'CaseLibrary excludes disabled cases');

var knowledgeWithCases = NS.AIEngine.buildKnowledgeContext(ctfSession);
assert(knowledgeWithCases.indexOf('周大福品牌疑慮破冰案例') !== -1 && knowledgeWithCases.indexOf('團隊共享實戰案例庫') !== -1, 'AIEngine.buildKnowledgeContext injects shared cases');

var liveAdvisorWithCases = NS.LiveEngine.buildLiveSystemPrompt(ctfSession, 'zh-TW');
assert(liveAdvisorWithCases.indexOf('周大福品牌疑慮破冰案例') !== -1, 'LiveEngine advisor prompt injects shared cases');

NS.CaseLibrary.deleteCase('qa_case_ctf');
NS.CaseLibrary.deleteCase('qa_case_all');
NS.CaseLibrary.deleteCase('qa_case_disabled');
assert(NS.CaseLibrary.getCachedCases().length === 0, 'CaseLibrary deleteCase removes items cleanly');

var v23Copy = [
  '案例共享庫',
  '團隊案例共享庫',
  '支援文字、即時語音口述與上傳語音檔（MP3/M4A/WAV）建立案例庫，模擬對話時會自動配對並提供一鍵引用與 AI 參考。',
  '已連線共享案例檔',
  '本機瀏覽器儲存（啟動伺服器可同步共享）',
  '匯入共享 JSON',
  '匯出共享 JSON',
  '新增／分享實戰案例',
  '編輯共享案例',
  'AI 一鍵整理案例結構',
  '文字輸入',
  '語音口述錄製',
  '上傳語音檔',
  '開始口述錄製',
  '停止並轉文字',
  '正在辨識語音檔...',
  '案例標題 *',
  '分享人（選填）',
  '對應產品／異議模組',
  '適用客戶類型（選填）',
  '最有效的破冰金句／關鍵數據（選填）',
  '完整案例經過與參考做法 *',
  '搜尋關鍵字標籤（選填，以逗號分隔）',
  '儲存至共享案例庫',
  '更新共享案例',
  '相關實戰案例參考',
  '引用插入',
  '暫停引用',
  '啟用引用',
  '對話引用中',
  '已停用'
].join('\n');
var v23Simp = NS.I18n.toSimp(v23Copy);
var v23Leaks = [];
for (var v23i = 0; v23i < v23Simp.length; v23i++) {
  var v23c = v23Simp.charAt(v23i);
  if (forbiddenTC.indexOf(v23c) !== -1 && v23Leaks.indexOf(v23c) === -1) v23Leaks.push(v23c);
}
assert(v23Leaks.length === 0, 'v23 shared case library UI strings convert cleanly to Simplified (leaked: ' + v23Leaks.join('') + ')');

// 25. v26 AuthGate SHA-256 digest, password verification & i18n check
assert(Boolean(NS.AuthGate), 'AuthGate module loaded');
assert(NS.AuthGate.sha256('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'AuthGate.sha256 matches FIPS 180-4 test vector');
assert(/^[0-9a-f]{64}$/.test(NS.AuthGate.PASSWORD_HASH), 'AuthGate.PASSWORD_HASH is valid 64-char hex');
assert(NS.AuthGate.verifyPassword('HF' + '8888') === true, 'AuthGate.verifyPassword accepts configured password');
assert(NS.AuthGate.verifyPassword('wrongpass') === false, 'AuthGate.verifyPassword rejects wrong password');
assert(NS.AuthGate.verifyPassword('') === false, 'AuthGate.verifyPassword rejects empty password');

var v26Copy = [
  '團隊內部練習系統・請輸入登入密碼',
  '團隊登入密碼',
  '請輸入團隊登入密碼',
  '記住此裝置（下次免重複輸入）',
  '登入系統',
  '登入成功，歡迎使用！',
  '密碼錯誤，請重新輸入',
  '登出',
  '已登出並鎖定系統'
].join('\n');
var v26Simp = NS.I18n.toSimp(v26Copy);
var v26Leaks = [];
for (var v26i = 0; v26i < v26Simp.length; v26i++) {
  var v26c = v26Simp.charAt(v26i);
  if (forbiddenTC.indexOf(v26c) !== -1 && v26Leaks.indexOf(v26c) === -1) v26Leaks.push(v26c);
}
assert(v26Leaks.length === 0, 'v26 auth gate UI strings convert cleanly to Simplified (leaked: ' + v26Leaks.join('') + ')');

// 26. v27 4-page Setup Wizard UI strings Simplified Chinese check
var v27Copy = [
  '快速情境',
  '客戶背景',
  '產品與模式',
  '形象與開始',
  '直接進入對話室',
  '下一頁：客戶背景',
  '下一頁：產品與模式',
  '下一頁：形象與開始',
  '上一頁',
  '第 2 頁・設定客戶畫像與背景',
  '第 3 頁・選擇產品模組與練習模式',
  '第 4 頁・選擇真人形象並確認開始',
  '本場模擬設定總覽',
  '已選模組預覽',
  '進入模擬對話室',
  '儲存為我的預設'
].join('\n');
var v27Simp = NS.I18n.toSimp(v27Copy);
var v27Leaks = [];
for (var v27i = 0; v27i < v27Simp.length; v27i++) {
  var v27c = v27Simp.charAt(v27i);
  if (forbiddenTC.indexOf(v27c) !== -1 && v27Leaks.indexOf(v27c) === -1) v27Leaks.push(v27c);
}
assert(v27Leaks.length === 0, 'v27 4-page wizard UI strings convert cleanly to Simplified (leaked: ' + v27Leaks.join('') + ')');

// 27. v28 Qwen Audio 4 Live provider, endpoints, session payload & i18n check
assert(typeof NS.AIEngine.getQwenBaseUrl === 'function', 'AIEngine exposes getQwenBaseUrl');
assert(NS.AIEngine.getQwenBaseUrl('intl').indexOf('dashscope-intl.aliyuncs.com') !== -1, 'Qwen intl base URL uses dashscope-intl');
assert(NS.AIEngine.getQwenBaseUrl('cn').indexOf('dashscope.aliyuncs.com') !== -1, 'Qwen cn base URL uses dashscope');
assert(NS.LiveEngine.QWEN_LIVE_MODELS[0] === 'qwen-audio-4-live', 'Default Qwen live model is qwen-audio-4-live');
assert(NS.LiveEngine.resolveQwenVoice('auto', 'f', '陳總') === 'zhixia', 'resolveQwenVoice maps female gender to zhixia');
assert(NS.LiveEngine.resolveQwenVoice('auto', 'm', '林小姐') === 'wulong', 'resolveQwenVoice maps male gender to wulong');
assert(NS.LiveEngine.resolveQwenVoice('Ethan', 'm', '陳總') === 'wulong', 'resolveQwenVoice migrates legacy Ethan to wulong');
assert(NS.LiveEngine.resolveQwenVoice('Cherry', 'f', '林小姐') === 'xiaoman', 'resolveQwenVoice migrates legacy Cherry to xiaoman');
assert(NS.LiveEngine.resolveQwenVoice('yunshu', 'm', '周先生') === 'wulong', 'resolveQwenVoice recovers mislabeled yunshu for male avatar');
assert(NS.LiveEngine.resolveQwenVoice('yunshu', 'f', '林小姐') === 'yunshu', 'resolveQwenVoice keeps explicit yunshu for female avatar');
assert(NS.LiveEngine.resolveQwenVoice('wanfeng', 'm', '陳總') === 'wanfeng', 'resolveQwenVoice respects explicit voice selection');
assert(Array.isArray(NS.LiveEngine.QWEN_LIVE_VOICES) && NS.LiveEngine.QWEN_LIVE_VOICES.indexOf('wulong') !== -1, 'QWEN_LIVE_VOICES lists official voices');
var qUrlStd = NS.LiveEngine.buildQwenLiveWsUrl({ qwenRegion: 'intl', qwenLiveModel: 'qwen-audio-4-live', qwenWorkspaceId: '' });
assert(qUrlStd === 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime?model=qwen-audio-4-live', 'buildQwenLiveWsUrl standard intl URL ok');
var qUrlWs = NS.LiveEngine.buildQwenLiveWsUrl({ qwenRegion: 'cn', qwenLiveModel: 'qwen-audio-4-live', qwenWorkspaceId: 'ws-abc123' });
assert(qUrlWs === 'wss://ws-abc123.cn-beijing.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-4-live', 'buildQwenLiveWsUrl workspace cn URL ok');

var qSession = NS.OfflineEngine.createSession({
  clientName: '林小姐',
  attitude: 'hesitant',
  interest: 'medium',
  background: 'family_mom',
  dialect: 'hk',
  primaryModule: 'guard168',
  secondaryModule: '',
  mode: 'training'
});
var qPayload = NS.LiveEngine.buildQwenSessionUpdatePayload(qSession, { model: 'qwen-audio-4-live', isNativeLive: true, qwenVoice: 'auto', gender: 'f', uiLang: 'zh-TW' });
assert(qPayload.type === 'session.update' && qPayload.session.model === 'beta', 'Qwen /api-ws/v1/live session.update uses model=beta');
assert(qPayload.session.delegation && qPayload.session.delegation.type === 'none', 'Qwen /api-ws/v1/live session.update sets delegation.type=none');
assert(qPayload.session.input_audio_format === undefined && qPayload.session.output_audio_format === undefined && qPayload.session.turn_detection === undefined, 'Qwen /api-ws/v1/live session.update omits legacy realtime-only fields');
assert(qPayload.session.voice === 'zhixia' && qPayload.session.modalities.indexOf('audio') !== -1, 'Qwen session.update sets voice and audio modality');
assert(qPayload.session.instructions.indexOf('林小姐') !== -1, 'Qwen session.update injects system prompt');
var qPayloadLegacy = NS.LiveEngine.buildQwenSessionUpdatePayload(qSession, { model: 'qwen-audio-4-live', isNativeLive: false, qwenVoice: 'auto', gender: 'm', uiLang: 'zh-TW' });
assert(qPayloadLegacy.session.model === 'qwen-audio-4-live' && qPayloadLegacy.session.input_audio_format === 'pcm16' && qPayloadLegacy.session.voice === 'wulong', 'Qwen legacy /realtime payload keeps pcm16 & model');

var v28Copy = [
  '阿里雲 Qwen Audio 4 Live（全雙工即時語音＋對話）',
  '支援原生全雙工 qwen-audio-4-live 真人語音通話，以及通義千問對話與評分。',
  '區域端點',
  '新加坡國際版',
  '中國北京',
  '即時語音模型',
  'Workspace ID（選填，Model Studio 專區域名）',
  '即時語音音色',
  '自動依形象性別配對（男 yunshu / 女 zhixia）',
  '自然女聲',
  '沉穩男聲',
  '成熟男聲',
  '溫柔女聲',
  '磁性男聲',
  '親切女聲',
  '自訂 WebSocket 中繼網址（選填）',
  '瀏覽器 WebSocket 無法直接帶 Bearer 標頭，本地啟動「啟動練習.command」會自動開啟中繼。'
].join('\n');
var v28Simp = NS.I18n.toSimp(v28Copy);
var v28Leaks = [];
for (var v28i = 0; v28i < v28Simp.length; v28i++) {
  var v28c = v28Simp.charAt(v28i);
  if (forbiddenTC.indexOf(v28c) !== -1 && v28Leaks.indexOf(v28c) === -1) v28Leaks.push(v28c);
}
assert(v28Leaks.length === 0, 'v28 Qwen Audio 4 Live UI strings convert cleanly to Simplified (leaked: ' + v28Leaks.join('') + ')');

// 28. v29 Qwen workspace-dedicated HTTP endpoint, HK region & label i18n check
assert(NS.AIEngine.getQwenBaseUrl('intl', 'ws-test123') === 'https://ws-test123.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1', 'Qwen intl workspace HTTP URL ok');
assert(NS.AIEngine.getQwenBaseUrl('hk', 'ws-test123') === 'https://ws-test123.cn-hongkong.maas.aliyuncs.com/compatible-mode/v1', 'Qwen hk workspace HTTP URL ok');
assert(NS.LiveEngine.buildQwenLiveWsUrl({ qwenRegion: 'hk', qwenLiveModel: 'qwen-audio-4-live', qwenWorkspaceId: 'ws-test123' }) === 'wss://ws-test123.cn-hongkong.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-4-live', 'Qwen hk workspace WS URL ok');
assert(NS.LiveEngine.getQwenAudioAppendType('wss://ws-x.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-4-live') === 'session.input_audio.append', 'Qwen /api-ws/v1/live uses session.input_audio.append');
assert(NS.LiveEngine.getQwenAudioAppendType('wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime?model=qwen-audio-4-live') === 'input_audio_buffer.append', 'Qwen /api-ws/v1/realtime uses input_audio_buffer.append');
var v29Copy = [
  '對話／評分文字模型（建議 qwen-plus）',
  '中國香港 (cn-hongkong)',
  '請將上方「對話／評分文字模型」改為 qwen-plus 或 qwen-turbo（即時語音模型 qwen-audio-4-live 請填在下方的「即時語音模型」欄位）。'
].join('\n');
var v29Simp = NS.I18n.toSimp(v29Copy);
var v29Leaks = [];
for (var v29i = 0; v29i < v29Simp.length; v29i++) {
  var v29c = v29Simp.charAt(v29i);
  if (forbiddenTC.indexOf(v29c) !== -1 && v29Leaks.indexOf(v29c) === -1) v29Leaks.push(v29c);
}
assert(v29Leaks.length === 0, 'v29 Qwen endpoint & label strings convert cleanly to Simplified (leaked: ' + v29Leaks.join('') + ')');

// 29. v32 Qwen relay candidate probing & HTTPS error i18n check
assert(typeof NS.LiveEngine.getQwenRelayCandidates === 'function', 'LiveEngine exposes getQwenRelayCandidates');
var rcCustom = NS.LiveEngine.getQwenRelayCandidates({ qwenWsProxyUrl: ' wss://relay.example.com/qwen ' }, { qwenProxyReady: true, qwenProxyPort: 8766 });
assert(rcCustom.length === 1 && rcCustom[0] === 'wss://relay.example.com/qwen', 'getQwenRelayCandidates returns custom proxy only');
var rcFallback = NS.LiveEngine.getQwenRelayCandidates({ qwenWsProxyUrl: '' }, { qwenProxyReady: false, qwenProxyPort: 0 });
assert(rcFallback.length === 2 && rcFallback[0] === 'ws://127.0.0.1:8766/qwen-live' && rcFallback[1] === 'ws://127.0.0.1:8767/qwen-live', 'getQwenRelayCandidates falls back to 8766/8767 loopback');
var rcDedup = NS.LiveEngine.getQwenRelayCandidates({}, { qwenProxyReady: true, qwenProxyPort: 8766 });
assert(rcDedup.length === 2 && rcDedup[0] === 'ws://127.0.0.1:8766/qwen-live' && rcDedup[1] === 'ws://127.0.0.1:8767/qwen-live', 'getQwenRelayCandidates deduplicates active port first');
var rcCustomPort = NS.LiveEngine.getQwenRelayCandidates({}, { qwenProxyReady: true, qwenProxyPort: 9000 });
assert(rcCustomPort.length === 3 && rcCustomPort[0] === 'ws://127.0.0.1:9000/qwen-live', 'getQwenRelayCandidates puts detected port first');
var v32Copy = '未能連上本機 Qwen 中繼（目前在線上 HTTPS 頁面）。若在本機電腦使用，請確認已啟動「啟動練習.command」或改開 http://localhost:8765/index.html；若在手機或異地使用，請於 AI 設定填入 wss:// 自訂中繼網址（或改用 Gemini 即時通話）。';
var v32Simp = NS.I18n.toSimp(v32Copy);
var v32Leaks = [];
for (var v32i = 0; v32i < v32Simp.length; v32i++) {
  var v32c = v32Simp.charAt(v32i);
  if (forbiddenTC.indexOf(v32c) !== -1 && v32Leaks.indexOf(v32c) === -1) v32Leaks.push(v32c);
}
assert(v32Leaks.length === 0, 'v32 HTTPS Qwen relay error string converts cleanly to Simplified (leaked: ' + v32Leaks.join('') + ')');

// 30. v33 Qwen PCM energy gating, opener payload & accurate voice labels i18n check
assert(typeof NS.LiveEngine.measurePcmEnergy === 'function', 'LiveEngine exposes measurePcmEnergy');
var silentEnergy = NS.LiveEngine.measurePcmEnergy(new Float32Array(128));
assert(silentEnergy.rms === 0 && silentEnergy.peak === 0, 'measurePcmEnergy returns 0 for silent PCM');
var loudSamples = new Float32Array(128);
for (var lsi = 0; lsi < loudSamples.length; lsi++) loudSamples[lsi] = 0.25;
var loudEnergy = NS.LiveEngine.measurePcmEnergy(loudSamples);
assert(loudEnergy.rms > 0.008 && loudEnergy.peak >= 0.25, 'measurePcmEnergy detects audible PCM');

assert(typeof NS.LiveEngine.buildQwenOpenerItemPayload === 'function', 'LiveEngine exposes buildQwenOpenerItemPayload');
var openerPayload = NS.LiveEngine.buildQwenOpenerItemPayload(qSession);
assert(openerPayload.type === 'session.item.create' && openerPayload.item.role === 'user' && openerPayload.item.content[0].type === 'input_text', 'buildQwenOpenerItemPayload builds valid session.item.create message');

var v33Copy = [
  '自動依形象性別配對（男 nanchuan / 女 zhixia）',
  'nanchuan（南川・磁性男聲）',
  'wulong（烏龍・成熟沉穩男聲）',
  'xuesong（雪松・冷靜自信男聲）',
  'zhixia（知夏・自然女聲）',
  'yunshu（雲舒・溫和女聲）',
  'xiaoman（小曼・親切女聲）',
  'qingyou（清悠・清新女聲）'
].join('\n');
var v33Simp = NS.I18n.toSimp(v33Copy);
var v33Leaks = [];
for (var v33i = 0; v33i < v33Simp.length; v33i++) {
  var v33c = v33Simp.charAt(v33i);
  if (forbiddenTC.indexOf(v33c) !== -1 && v33Leaks.indexOf(v33c) === -1) v33Leaks.push(v33c);
}
assert(v33Leaks.length === 0, 'v33 Qwen voice labels convert cleanly to Simplified (leaked: ' + v33Leaks.join('') + ')');

// 31. v34 live bar feedback & auto voice label i18n check
var v34Copy = [
  '自動依形象性別配對（男 wulong / 女 zhixia）',
  '音色：',
  '正在依據 54 頁手冊生成深度評分報告，請稍候...',
  '評分生成中...',
  '正在重新連線真人通話...',
  '正在生成評分報告，請稍候...',
  '本輪尚無對話紀錄，已結束通話並返回待命狀態'
].join('\n');
var v34Simp = NS.I18n.toSimp(v34Copy);
var v34Leaks = [];
for (var v34i = 0; v34i < v34Simp.length; v34i++) {
  var v34c = v34Simp.charAt(v34i);
  if (forbiddenTC.indexOf(v34c) !== -1 && v34Leaks.indexOf(v34c) === -1) v34Leaks.push(v34c);
}
assert(v34Leaks.length === 0, 'v34 live bar feedback strings convert cleanly to Simplified (leaked: ' + v34Leaks.join('') + ')');

// 32. v35 PDF / PPTX document import in Shared Case Library
var docNorm = NS.CaseLibrary.normalizeCase({ sourceType: 'doc_file', title: '產品簡報案例', content: '償付能力充足率充足。' });
assert(docNorm.sourceType === 'doc_file', 'CaseLibrary.normalizeCase preserves doc_file sourceType');
var samplePptxXml = '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:txBody>' +
  '<a:p><a:r><a:t>港灣金融 </a:t></a:r><a:r><a:t>實現率 &amp; 償付能力</a:t></a:r></a:p>' +
  '<a:p><a:r><a:t>重點：&lt;保證現金價值&gt;</a:t></a:r></a:p>' +
  '</p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
var extractedSlide = NS.CaseLibrary.extractPptxXmlText(samplePptxXml);
assert(extractedSlide === '港灣金融 實現率 & 償付能力\n重點：<保證現金價值>', 'extractPptxXmlText parses DrawingML paragraphs and XML entities');
assert(typeof NS.CaseLibrary.extractDocumentFile === 'function', 'CaseLibrary exposes extractDocumentFile');
assert(typeof NS.AIEngine.extractTextFromPdf === 'function', 'AIEngine exposes extractTextFromPdf');

var v35Copy = [
  '匯入 PDF / PPTX',
  'PDF / PPTX 檔案',
  '正在解析檔案內容...',
  '支援 PDF 與 PowerPoint (.pptx) 簡報檔（最大 50MB），自動擷取頁數與投影片重點文字，擷取後可點「AI 一鍵整理」自動分類',
  '檔案文字擷取完成',
  '張投影片',
  '內容較長已擷取前段',
  '檔案解析失敗：',
  '此 PDF 為純圖片掃描檔，請於右上角填入 Gemini API Key（支援 PDF 識別）或直接貼上文字',
  '不支援舊版 .ppt 格式，請先於 PowerPoint / Keynote 另存為 .pptx 或 .pdf'
].join('\n');
var v35Simp = NS.I18n.toSimp(v35Copy);
var v35Leaks = [];
for (var v35i = 0; v35i < v35Simp.length; v35i++) {
  var v35c = v35Simp.charAt(v35i);
  if (forbiddenTC.indexOf(v35c) !== -1 && v35Leaks.indexOf(v35c) === -1) v35Leaks.push(v35c);
}
assert(v35Leaks.length === 0, 'v35 PDF/PPTX UI strings convert cleanly to Simplified (leaked: ' + v35Leaks.join('') + ')');

// 33. v36 Simplified Chinese phrase conversion for 支援/擷取 & unified import labels
assert(NS.I18n.toSimp('支援 PDF 與擷取重點') === '支持 PDF 与撷取重点', 'I18n.toSimp converts 支援->支持 and 擷取->撷取');
var v36Copy = [
  '📥 匯入 PDF / PPTX / JSON',
  '📂 選擇 PDF / PPTX 檔案',
  '亦可直接將 PDF / PPTX 拖曳到此處',
  '請確認下方內容後按「儲存至共享案例庫」',
  '匯入失敗：請確認為有效的 PDF、PPTX 或案例 JSON 檔案'
].join('\n');
var v36Simp = NS.I18n.toSimp(v36Copy);
var v36Leaks = [];
for (var v36i = 0; v36i < v36Simp.length; v36i++) {
  var v36c = v36Simp.charAt(v36i);
  if (forbiddenTC.indexOf(v36c) !== -1 && v36Leaks.indexOf(v36c) === -1) v36Leaks.push(v36c);
}
assert(v36Leaks.length === 0, 'v36 unified doc import UI strings convert cleanly to Simplified (leaked: ' + v36Leaks.join('') + ')');

print('\n=== SUMMARY ===');
print('PASSED: ' + passed + ' | FAILED: ' + failed);
if (failed > 0) {
  throw new Error(failed + ' test(s) failed');
}
