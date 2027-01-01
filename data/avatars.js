(function (global) {
  'use strict';

  var AVATARS = [
    {
      id: 'boss_m',
      label: '陳總・沉穩企業家',
      roleHint: '民企老闆・謹慎務實',
      defaultBackground: 'entrepreneur',
      gender: 'm',
      bgSrc: 'assets/avatars/boss_m_bg.jpg',
      fgSrc: 'assets/avatars/boss_m_fg.png',
      closedSrc: 'assets/avatars/boss_m_closed.jpg',
      openSrc: 'assets/avatars/boss_m_open.jpg',
      blinkSrc: '',
      brows: { x: 0.502, y: 0.335, rx: 0.169, ry: 0.04 },
      mouth: { x: 0.5, y: 0.565, rx: 0.111, ry: 0.082 },
      eyes: { x: 0.5, y: 0.376, rx: 0.141, ry: 0.048 }
    },
    {
      id: 'mom_f',
      label: '林小姐・知性年輕媽媽',
      roleHint: '中產家庭・細心溫和',
      defaultBackground: 'family_mom',
      gender: 'f',
      bgSrc: 'assets/avatars/mom_f_bg.jpg',
      fgSrc: 'assets/avatars/mom_f_fg.png',
      closedSrc: 'assets/avatars/mom_f_closed.jpg',
      openSrc: 'assets/avatars/mom_f_open.jpg',
      blinkSrc: 'assets/avatars/mom_f_blink.jpg',
      brows: { x: 0.502, y: 0.295, rx: 0.167, ry: 0.033 },
      mouth: { x: 0.501, y: 0.52, rx: 0.117, ry: 0.082 },
      eyes: { x: 0.501, y: 0.34, rx: 0.141, ry: 0.048 }
    },
    {
      id: 'exec_m',
      label: '張總監・金融科技高管',
      roleHint: '數據派・重視邏輯',
      defaultBackground: 'finance_exec',
      gender: 'm',
      bgSrc: 'assets/avatars/exec_m_bg.jpg',
      fgSrc: 'assets/avatars/exec_m_fg.png',
      closedSrc: 'assets/avatars/exec_m_closed.jpg',
      openSrc: 'assets/avatars/exec_m_open.jpg',
      blinkSrc: '',
      brows: { x: 0.501, y: 0.345, rx: 0.195, ry: 0.044 },
      mouth: { x: 0.501, y: 0.604, rx: 0.123, ry: 0.082 },
      eyes: { x: 0.5, y: 0.393, rx: 0.153, ry: 0.048 }
    },
    {
      id: 'worker_m',
      label: '周先生・香港中環白領',
      roleHint: '高才優才・講求效率',
      defaultBackground: 'hk_worker',
      gender: 'm',
      bgSrc: 'assets/avatars/worker_m_bg.jpg',
      fgSrc: 'assets/avatars/worker_m_fg.png',
      closedSrc: 'assets/avatars/worker_m_closed.jpg',
      openSrc: 'assets/avatars/worker_m_open.jpg',
      blinkSrc: '',
      brows: { x: 0.502, y: 0.33, rx: 0.173, ry: 0.041 },
      mouth: { x: 0.502, y: 0.558, rx: 0.115, ry: 0.082 },
      eyes: { x: 0.502, y: 0.369, rx: 0.142, ry: 0.048 }
    },
    {
      id: 'retiree_f',
      label: '王太太・優雅準退休女士',
      roleHint: '養老穩健・重視安心',
      defaultBackground: 'pre_retiree',
      gender: 'f',
      bgSrc: 'assets/avatars/retiree_f_bg.jpg',
      fgSrc: 'assets/avatars/retiree_f_fg.png',
      closedSrc: 'assets/avatars/retiree_f_closed.jpg',
      openSrc: 'assets/avatars/retiree_f_open.jpg',
      blinkSrc: '',
      brows: { x: 0.501, y: 0.326, rx: 0.182, ry: 0.044 },
      mouth: { x: 0.5, y: 0.576, rx: 0.12, ry: 0.082 },
      eyes: { x: 0.5, y: 0.376, rx: 0.147, ry: 0.048 }
    },
    {
      id: 'hnwi_m',
      label: '李總・高淨值投資人',
      roleHint: '資產傳承・氣場沉穩',
      defaultBackground: 'hnwi_investor',
      gender: 'm',
      bgSrc: 'assets/avatars/hnwi_m_bg.jpg',
      fgSrc: 'assets/avatars/hnwi_m_fg.png',
      closedSrc: 'assets/avatars/hnwi_m_closed.jpg',
      openSrc: 'assets/avatars/hnwi_m_open.jpg',
      blinkSrc: '',
      brows: { x: 0.501, y: 0.325, rx: 0.167, ry: 0.044 },
      mouth: { x: 0.502, y: 0.555, rx: 0.108, ry: 0.082 },
      eyes: { x: 0.501, y: 0.364, rx: 0.14, ry: 0.048 }
    }
  ];

  function getAvatar(id) {
    for (var i = 0; i < AVATARS.length; i++) {
      if (AVATARS[i].id === id) return AVATARS[i];
    }
    return AVATARS[0];
  }

  function getDefaultAvatarForBackground(bgId) {
    for (var i = 0; i < AVATARS.length; i++) {
      if (AVATARS[i].defaultBackground === bgId) return AVATARS[i].id;
    }
    return AVATARS[0].id;
  }

  global.SalesTrainer = global.SalesTrainer || {};
  global.SalesTrainer.Avatars = {
    AVATARS: AVATARS,
    getAvatar: getAvatar,
    getDefaultAvatarForBackground: getDefaultAvatarForBackground
  };
})(typeof window !== 'undefined' ? window : globalThis);
