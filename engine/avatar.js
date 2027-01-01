(function (global) {
  'use strict';

  var MOOD_VISUALS = {
    '冷淡': { tiltDeg: -0.9, browLift: -0.5, tintColor: '30, 58, 95', tintAlpha: 0.07, ringColor: '#64748B', breathSpeed: 0.0012 },
    '防備': { tiltDeg: -1.1, browLift: -0.8, tintColor: '120, 42, 42', tintAlpha: 0.06, ringColor: '#B45309', breathSpeed: 0.00135 },
    '疑惑': { tiltDeg: 1.4, browLift: 1.6, tintColor: '160, 105, 30', tintAlpha: 0.05, ringColor: '#D97706', breathSpeed: 0.0013 },
    '思考': { tiltDeg: 0.8, browLift: 0.3, tintColor: '55, 65, 81', tintAlpha: 0.04, ringColor: '#94A3B8', breathSpeed: 0.00125 },
    '鬆動': { tiltDeg: 0.3, browLift: 0.7, tintColor: '23, 114, 69', tintAlpha: 0.05, ringColor: '#0D9488', breathSpeed: 0.0013 },
    '認同': { tiltDeg: 0.2, browLift: 1.1, tintColor: '23, 114, 69', tintAlpha: 0.07, ringColor: '#177245', breathSpeed: 0.0013 },
    '反感': { tiltDeg: -1.5, browLift: -1.0, tintColor: '153, 27, 27', tintAlpha: 0.11, ringColor: '#DC2626', breathSpeed: 0.0015 },
    '專業回應': { tiltDeg: 0.1, browLift: 0.6, tintColor: '139, 29, 36', tintAlpha: 0.04, ringColor: '#C59B4E', breathSpeed: 0.00125 }
  };

  function getNS() {
    return global.SalesTrainer || {};
  }

  function smoothAudioEnvelope(prev, target, dtMs) {
    var p = Math.max(0, Math.min(1, Number(prev) || 0));
    var t = Math.max(0, Math.min(1, Number(target) || 0));
    var dt = Math.max(1, Math.min(100, Number(dtMs) || 16));
    // Snappy attack (~28ms) for crisp syllable openings, clean release (~68ms)
    var tau = t > p ? 28 : 68;
    var alpha = 1 - Math.exp(-dt / tau);
    return p + (t - p) * alpha;
  }

  function computeBlinkAlpha(elapsedMs, blinkDurationMs) {
    var dur = Number(blinkDurationMs) || 155;
    var e = Number(elapsedMs) || 0;
    if (e <= 0 || e >= dur) return 0;
    var phase = e / dur;
    return 0.5 * (1 - Math.cos(phase * Math.PI * 2));
  }

  function getMoodVisualConfig(mood) {
    var key = String(mood || '').trim();
    if (MOOD_VISUALS[key]) return Object.assign({}, MOOD_VISUALS[key]);
    return Object.assign({}, MOOD_VISUALS['思考']);
  }

  var imageCache = {};

  function loadCachedImage(src) {
    if (!src || typeof Image === 'undefined') return null;
    if (imageCache[src]) return imageCache[src];
    var img = new Image();
    img.decoding = 'async';
    img.src = src;
    imageCache[src] = img;
    return img;
  }

  function isReady(img) {
    return Boolean(img && img.complete && img.naturalWidth > 0);
  }

  function createController(canvasEl) {
    if (!canvasEl || !canvasEl.getContext) {
      return {
        setAvatar: function () {},
        setMood: function () {},
        setSpeaking: function () {},
        setAudioLevel: function () {},
        setUserSpeaking: function () {},
        setCallState: function () {},
        triggerNod: function () {},
        destroy: function () {}
      };
    }

    var ctx = canvasEl.getContext('2d');
    var maskCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    var maskCtx = maskCanvas ? maskCanvas.getContext('2d') : null;

    var destroyed = false;
    var rafId = 0;
    var lastTs = 0;
    var startTs = 0;

    var currentAvatar = null;
    var imgs = { bg: null, fg: null, closed: null, open: null, blink: null };
    var mood = '思考';
    var callState = 'standby';
    var isSpeaking = false;

    var rawLevel = 0;
    var rawSpread = 0;
    var hasLiveSignal = false;
    var lastSignalTs = 0;
    var mouthOpen = 0;
    var smoothSpread = 0;
    var currentTilt = 0;
    var currentBrowLift = 0;

    var userLevel = 0;
    var smoothUserLevel = 0;
    var userWasSpeaking = false;
    var lastAutoNodTs = 0;

    var blinkStartTs = 0;
    var nextBlinkTs = 0;
    var nodStartTs = 0;

    function resolveAvatarObj(id) {
      var Avatars = getNS().Avatars;
      if (!Avatars || !Avatars.getAvatar) return null;
      return Avatars.getAvatar(id);
    }

    function setAvatar(id) {
      var next = resolveAvatarObj(id);
      if (!next) return;
      if (currentAvatar && currentAvatar.id === next.id && imgs.closed) return;
      currentAvatar = next;
      imgs = {
        bg: next.bgSrc ? loadCachedImage(next.bgSrc) : null,
        fg: next.fgSrc ? loadCachedImage(next.fgSrc) : null,
        closed: loadCachedImage(next.closedSrc),
        open: loadCachedImage(next.openSrc),
        blink: next.blinkSrc ? loadCachedImage(next.blinkSrc) : null
      };
    }

    function ensureCanvasSize() {
      var rect = canvasEl.getBoundingClientRect ? canvasEl.getBoundingClientRect() : { width: 300, height: 300 };
      var cssW = Math.max(120, Math.round(rect.width || 300));
      var cssH = Math.max(120, Math.round(rect.height || 300));
      var dpr = Math.min(2, (global.devicePixelRatio || 1));
      var targetW = Math.round(cssW * dpr);
      var targetH = Math.round(cssH * dpr);
      if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
        canvasEl.width = targetW;
        canvasEl.height = targetH;
      }
      if (maskCanvas && (maskCanvas.width !== targetW || maskCanvas.height !== targetH)) {
        maskCanvas.width = targetW;
        maskCanvas.height = targetH;
      }
      return { w: targetW, h: targetH, dpr: dpr };
    }

    function drawCoverImage(targetCtx, img, w, h, extraYOffsetPx) {
      var iw = img.naturalWidth || img.width || 512;
      var ih = img.naturalHeight || img.height || 512;
      var scale = Math.max(w / iw, h / ih);
      var dw = iw * scale;
      var dh = ih * scale;
      var dx = (w - dw) / 2;
      var dy = (h - dh) / 2 + (extraYOffsetPx || 0);
      targetCtx.drawImage(img, dx, dy, dw, dh);
    }

    function compositeFeatheredOval(img, w, h, box, alpha, extraYOffsetPx, scaleX, scaleY, anchorYRatio) {
      if (!maskCtx || !maskCanvas || !isReady(img) || alpha <= 0.01) return;
      var cx = box.x * w;
      var cy = box.y * h + (extraYOffsetPx || 0);
      var rx = box.rx * w;
      var ry = box.ry * h;
      var sx = scaleX || 1;
      var sy = scaleY || 1;
      var anchorY = box.y * h + (anchorYRatio || 0) * ry;

      maskCtx.save();
      maskCtx.setTransform(1, 0, 0, 1, 0, 0);
      maskCtx.clearRect(0, 0, w, h);
      maskCtx.globalCompositeOperation = 'source-over';
      maskCtx.translate(cx, anchorY);
      maskCtx.scale(sx, sy);
      maskCtx.translate(-cx, -anchorY);
      drawCoverImage(maskCtx, img, w, h, extraYOffsetPx);

      maskCtx.globalCompositeOperation = 'destination-in';
      maskCtx.setTransform(1, 0, 0, 1, 0, 0);
      maskCtx.translate(cx, cy);
      maskCtx.scale(rx * Math.max(1, sx * 0.98), ry * Math.max(1, sy * 1.02));
      var grad = maskCtx.createRadialGradient(0, 0, 0.36, 0, 0, 1.0);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(0.68, 'rgba(0,0,0,0.92)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      maskCtx.fillStyle = grad;
      maskCtx.beginPath();
      maskCtx.arc(0, 0, 1.0, 0, Math.PI * 2);
      maskCtx.fill();
      maskCtx.restore();

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.drawImage(maskCanvas, 0, 0);
      ctx.restore();
    }

    function renderFrame(ts) {
      if (destroyed) return;
      if (!startTs) {
        startTs = ts;
        lastTs = ts;
        nextBlinkTs = ts + 1800 + Math.random() * 2000;
      }
      var dt = Math.min(80, Math.max(1, ts - lastTs));
      lastTs = ts;
      var t = ts - startTs;

      var size = ensureCanvasSize();
      var w = size.w;
      var h = size.h;
      var dpr = size.dpr;

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);

      var mCfg = getMoodVisualConfig(mood);

      // Mouth energy & formant spread
      var targetMouth = 0;
      var targetSpread = 0;
      var activeLive = hasLiveSignal && (ts - lastSignalTs < 260);
      if (activeLive) {
        targetMouth = Math.max(0, Math.min(1, rawLevel));
        targetSpread = Math.max(-1, Math.min(1, rawSpread));
      } else if (isSpeaking || callState === 'speaking') {
        var s1 = Math.sin(t * 0.0062 * Math.PI * 2);
        var s2 = Math.sin(t * 0.0094 * Math.PI * 2 + 1.1);
        var pauseGate = Math.sin(t * 0.0012 * Math.PI * 2) > -0.58 ? 1 : 0.05;
        targetMouth = Math.max(0, (0.42 + 0.36 * s1 + 0.24 * s2)) * pauseGate;
        targetMouth = Math.min(0.96, targetMouth);
        targetSpread = Math.sin(t * 0.0031 * Math.PI * 2) * 0.55;
      }
      mouthOpen = smoothAudioEnvelope(mouthOpen, targetMouth, dt);
      smoothSpread += (targetSpread - smoothSpread) * Math.min(1, dt / 95);

      smoothUserLevel += (userLevel - smoothUserLevel) * Math.min(1, dt / 220);

      // Calm, poised mood tilt & smooth eyebrow emphasis (NO rapid vibrating!)
      var targetTilt = (mCfg.tiltDeg * 0.65) * (Math.PI / 180);
      currentTilt += (targetTilt - currentTilt) * Math.min(1, dt / 650);
      var vocalBrowEmphasis = mouthOpen > 0.48 ? (mouthOpen - 0.48) * 3.0 : 0;
      var targetBrowLift = (mCfg.browLift + vocalBrowEmphasis) * dpr;
      currentBrowLift += (targetBrowLift - currentBrowLift) * Math.min(1, dt / 200);

      // Real blinking timer (only where genuine blink asset exists)
      var blinkAlpha = 0;
      if (isReady(imgs.blink)) {
        if (ts >= nextBlinkTs && blinkStartTs === 0) {
          blinkStartTs = ts;
        }
        if (blinkStartTs > 0) {
          var bElapsed = ts - blinkStartTs;
          if (bElapsed >= 155) {
            blinkStartTs = 0;
            nextBlinkTs = ts + 2600 + Math.random() * 2800;
          } else {
            blinkAlpha = computeBlinkAlpha(bElapsed, 155);
          }
        }
      }

      var hasLayered = isReady(imgs.bg) && isReady(imgs.fg);
      var closedReady = isReady(imgs.closed);

      if (!hasLayered && !closedReady) {
        var pGrad = ctx.createLinearGradient(0, 0, 0, h);
        pGrad.addColorStop(0, '#2B2F3A');
        pGrad.addColorStop(1, '#1A1E26');
        ctx.fillStyle = pGrad;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.font = '600 ' + Math.round(14 * dpr) + 'px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('正在載入真人形象...', w / 2, h / 2);
        ctx.restore();
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      if (hasLayered) {
        // LAYER 0: 100% tripod-locked static background — ZERO translate, rotate, or scale!
        drawCoverImage(ctx, imgs.bg, w, h, 0);

        // Gentle bottom-anchored person posture ONLY (background remains rock-steady!)
        var breathY = Math.sin(t * mCfg.breathSpeed) * 0.85 * dpr;
        var swayX = Math.sin(t * 0.00048) * 0.7 * dpr;
        var swayRot = Math.sin(t * 0.00042) * 0.0045;
        var oneShotNodY = 0;
        if (nodStartTs > 0) {
          var nElapsed = ts - nodStartTs;
          if (nElapsed >= 650) {
            nodStartTs = 0;
          } else {
            // Smooth ease-in-out affirming nod (max 2.4px, never bouncy)
            var p = nElapsed / 650;
            oneShotNodY = 0.5 * (1 - Math.cos(p * Math.PI * 2)) * 2.4 * dpr;
          }
        }
        var leanScale = 1 + smoothUserLevel * 0.014;
        var pivotX = w * 0.5;
        var pivotY = h * 1.08;

        ctx.save();
        ctx.translate(pivotX + swayX, pivotY + breathY + oneShotNodY);
        ctx.rotate(currentTilt + swayRot);
        ctx.scale(leanScale, leanScale);
        ctx.translate(-pivotX, -pivotY);

        // LAYER 1: Person foreground cutout
        drawCoverImage(ctx, imgs.fg, w, h, 0);

        // LAYER 2: Localized facial micro-expressions & crisp lip-sync
        if (Math.abs(currentBrowLift) > 0.25 && currentAvatar && currentAvatar.brows) {
          compositeFeatheredOval(imgs.fg, w, h, currentAvatar.brows, 0.75, -currentBrowLift, 1, 1, 0);
        }
        if (currentAvatar && currentAvatar.mouth && mouthOpen > 0.025) {
          var mScaleY = 1 + mouthOpen * 0.12;
          var mScaleX = 1 + smoothSpread * 0.05;
          var mAlpha = Math.min(1, Math.pow(mouthOpen, 0.72) * 1.15);
          compositeFeatheredOval(imgs.open, w, h, currentAvatar.mouth, mAlpha, 0, mScaleX, mScaleY, -0.28);
        }
        if (currentAvatar && currentAvatar.eyes && blinkAlpha > 0.02 && imgs.blink) {
          compositeFeatheredOval(imgs.blink, w, h, currentAvatar.eyes, blinkAlpha, 0, 1, 1, 0);
        }

        ctx.restore();
      } else {
        // Fallback while _bg/_fg are still loading: keep full image completely motionless!
        drawCoverImage(ctx, imgs.closed, w, h, 0);
        if (Math.abs(currentBrowLift) > 0.25 && currentAvatar && currentAvatar.brows) {
          compositeFeatheredOval(imgs.closed, w, h, currentAvatar.brows, 0.72, -currentBrowLift, 1, 1, 0);
        }
        if (currentAvatar && currentAvatar.mouth && mouthOpen > 0.025) {
          var fmScaleY = 1 + mouthOpen * 0.12;
          var fmScaleX = 1 + smoothSpread * 0.05;
          var fmAlpha = Math.min(1, Math.pow(mouthOpen, 0.72) * 1.15);
          compositeFeatheredOval(imgs.open, w, h, currentAvatar.mouth, fmAlpha, 0, fmScaleX, fmScaleY, -0.28);
        }
        if (currentAvatar && currentAvatar.eyes && blinkAlpha > 0.02 && imgs.blink) {
          compositeFeatheredOval(imgs.blink, w, h, currentAvatar.eyes, blinkAlpha, 0, 1, 1, 0);
        }
      }

      // LAYER 3: Static studio rim vignette & speaking/listening frame border
      var vig = ctx.createRadialGradient(w / 2, h * 0.42, w * 0.28, w / 2, h * 0.5, w * 0.72);
      vig.addColorStop(0, 'rgba(' + mCfg.tintColor + ', 0)');
      vig.addColorStop(1, 'rgba(' + mCfg.tintColor + ', ' + (mCfg.tintAlpha + 0.14).toFixed(3) + ')');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);

      if (mouthOpen > 0.06 || callState === 'speaking') {
        ctx.strokeStyle = mCfg.ringColor;
        ctx.globalAlpha = 0.28 + mouthOpen * 0.6;
        ctx.lineWidth = 4 * dpr;
        ctx.strokeRect(2 * dpr, 2 * dpr, w - 4 * dpr, h - 4 * dpr);
      } else if (smoothUserLevel > 0.12 && callState === 'listening') {
        ctx.strokeStyle = '#177245';
        ctx.globalAlpha = 0.2 + smoothUserLevel * 0.35;
        ctx.lineWidth = 3 * dpr;
        ctx.strokeRect(1.5 * dpr, 1.5 * dpr, w - 3 * dpr, h - 3 * dpr);
      }

      ctx.restore();
      rafId = requestAnimationFrame(renderFrame);
    }

    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(renderFrame);
    }

    return {
      setAvatar: setAvatar,
      setMood: function (nextMood) {
        if (nextMood) mood = String(nextMood);
      },
      setSpeaking: function (speaking) {
        isSpeaking = Boolean(speaking);
        if (!isSpeaking) {
          rawLevel = 0;
          rawSpread = 0;
          hasLiveSignal = false;
        }
      },
      setAudioLevel: function (level, isRealAudio, spread) {
        var clamped = Math.max(0, Math.min(1, Number(level) || 0));
        if (isRealAudio) {
          hasLiveSignal = true;
          lastSignalTs = (global.performance && performance.now) ? performance.now() : Date.now();
          rawLevel = clamped;
          if (typeof spread === 'number' && !isNaN(spread)) rawSpread = spread;
          if (clamped > 0.04) isSpeaking = true;
        } else {
          hasLiveSignal = false;
          rawLevel = clamped;
          rawSpread = 0;
          isSpeaking = clamped > 0.05;
        }
      },
      setUserSpeaking: function (level) {
        var clamped = Math.max(0, Math.min(1, Number(level) || 0));
        var now = (global.performance && performance.now) ? performance.now() : Date.now();
        userLevel = clamped;
        if (clamped > 0.18) {
          userWasSpeaking = true;
        } else if (userWasSpeaking && clamped < 0.08 && now - lastAutoNodTs > 2200) {
          userWasSpeaking = false;
          lastAutoNodTs = now;
          nodStartTs = now;
        }
      },
      setCallState: function (st) {
        callState = String(st || 'standby');
        if (callState === 'speaking') isSpeaking = true;
        else if (callState === 'standby' || callState === 'listening') {
          isSpeaking = false;
          rawLevel = 0;
          rawSpread = 0;
          hasLiveSignal = false;
        }
      },
      triggerNod: function () {
        nodStartTs = (global.performance && performance.now) ? performance.now() : Date.now();
      },
      destroy: function () {
        destroyed = true;
        if (rafId && typeof cancelAnimationFrame === 'function') {
          try { cancelAnimationFrame(rafId); } catch (e) { /* ignore */ }
          rafId = 0;
        }
      }
    };
  }

  global.SalesTrainer = global.SalesTrainer || {};
  global.SalesTrainer.AvatarEngine = {
    MOOD_VISUALS: MOOD_VISUALS,
    smoothAudioEnvelope: smoothAudioEnvelope,
    computeBlinkAlpha: computeBlinkAlpha,
    getMoodVisualConfig: getMoodVisualConfig,
    createController: createController
  };
})(typeof window !== 'undefined' ? window : globalThis);
