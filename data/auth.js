(function (global) {
  'use strict';

  var STORAGE_KEY = 'hf_trainer_auth_v1';
  var SALT = 'hf-sales-salt-v1::';
  var PASSWORD_HASH = '42cb650a46eca4eda8b9115d75465c2592e0263c057c15802e32c5d415b6f02e';

  // Pure-JS UTF-8 SHA-256 (works reliably on HTTPS, HTTP localhost, file://, and headless JSC)
  function sha256(input) {
    function rrot(v, n) { return (v >>> n) | (v << (32 - n)); }
    var K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    var H = [
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ];

    // Convert JS string to UTF-8 byte array
    var s = unescape(encodeURIComponent(String(input === null || input === undefined ? '' : input)));
    var bytes = [];
    for (var i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));

    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    var hi = Math.floor(bitLen / 0x100000000);
    var lo = bitLen >>> 0;
    bytes.push(
      (hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff,
      (lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff
    );

    var w = new Array(64);
    for (var offset = 0; offset < bytes.length; offset += 64) {
      for (var t = 0; t < 16; t++) {
        var idx = offset + t * 4;
        w[t] = ((bytes[idx] << 24) | (bytes[idx + 1] << 16) | (bytes[idx + 2] << 8) | bytes[idx + 3]) >>> 0;
      }
      for (var t2 = 16; t2 < 64; t2++) {
        var s0 = rrot(w[t2 - 15], 7) ^ rrot(w[t2 - 15], 18) ^ (w[t2 - 15] >>> 3);
        var s1 = rrot(w[t2 - 2], 17) ^ rrot(w[t2 - 2], 19) ^ (w[t2 - 2] >>> 10);
        w[t2] = (w[t2 - 16] + s0 + w[t2 - 7] + s1) >>> 0;
      }

      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (var j = 0; j < 64; j++) {
        var S1 = rrot(e, 6) ^ rrot(e, 11) ^ rrot(e, 25);
        var ch = (e & f) ^ ((~e) & g);
        var temp1 = (h + S1 + ch + K[j] + w[j]) >>> 0;
        var S0 = rrot(a, 2) ^ rrot(a, 13) ^ rrot(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      H[0] = (H[0] + a) >>> 0;
      H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0;
      H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0;
      H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0;
      H[7] = (H[7] + h) >>> 0;
    }

    var hex = '';
    for (var k = 0; k < 8; k++) {
      var part = (H[k] >>> 0).toString(16);
      while (part.length < 8) part = '0' + part;
      hex += part;
    }
    return hex;
  }

  function verifyPassword(input) {
    var clean = String(input === null || input === undefined ? '' : input).trim();
    if (!clean) return false;
    return sha256(SALT + clean) === PASSWORD_HASH;
  }

  function isAuthenticated() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && localStorage.getItem(STORAGE_KEY) === PASSWORD_HASH) {
        return true;
      }
    } catch (e) { /* ignore */ }
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage && sessionStorage.getItem(STORAGE_KEY) === PASSWORD_HASH) {
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function login(password, remember) {
    if (!verifyPassword(password)) return false;
    var keep = remember !== false;
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        if (keep) localStorage.setItem(STORAGE_KEY, PASSWORD_HASH);
        else localStorage.removeItem(STORAGE_KEY);
      }
    } catch (e) { /* ignore */ }
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage) {
        sessionStorage.setItem(STORAGE_KEY, PASSWORD_HASH);
      }
    } catch (e) { /* ignore */ }
    return true;
  }

  function logout() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) localStorage.removeItem(STORAGE_KEY);
    } catch (e) { /* ignore */ }
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage) sessionStorage.removeItem(STORAGE_KEY);
    } catch (e) { /* ignore */ }
  }

  global.SalesTrainer = global.SalesTrainer || {};
  global.SalesTrainer.AuthGate = {
    PASSWORD_HASH: PASSWORD_HASH,
    sha256: sha256,
    verifyPassword: verifyPassword,
    isAuthenticated: isAuthenticated,
    login: login,
    logout: logout
  };
})(typeof window !== 'undefined' ? window : globalThis);
