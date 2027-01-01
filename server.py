#!/usr/bin/env python3
"""
Local server for Harbour Finance Sales Roleplay Trainer.
Serves static files plus offline speech-to-text (faster-whisper) and macOS TTS (say).
"""
import argparse
import asyncio
import functools
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import warnings
import xml.etree.ElementTree as ET
import zipfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

warnings.filterwarnings('ignore', category=RuntimeWarning)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CASES_FILE = os.path.join(BASE_DIR, 'data', 'shared_cases.json')
APP_VERSION = '37'
_cases_lock = threading.Lock()
ALLOWED_STT_EXTS = {'.mp3', '.m4a', '.wav', '.webm', '.ogg', '.mp4', '.aac', '.flac'}

# Detect PyMuPDF (fitz) for local PDF text extraction & macOS Swift Vision OCR
PDF_EXTRACT_AVAILABLE = False
try:
    import fitz  # noqa: F401
    PDF_EXTRACT_AVAILABLE = True
except Exception:
    PDF_EXTRACT_AVAILABLE = False
MAC_VISION_OCR_AVAILABLE = shutil.which('swift') is not None

# Optional local WebSocket Auth Relay for Alibaba Cloud Qwen Audio 4 Live
_qwen_proxy_ready = False
_qwen_proxy_port = 0
try:
    import websockets  # noqa: F401
    _websockets_available = True
except Exception:
    _websockets_available = False

# Detect macOS fallback TTS
LOCAL_TTS_AVAILABLE = shutil.which('say') is not None

# Detect Edge Neural TTS (authentic HK Cantonese & Mainland Mandarin human voices)
EDGE_TTS_AVAILABLE = False
try:
    import edge_tts  # noqa: F401
    EDGE_TTS_AVAILABLE = True
except Exception:
    EDGE_TTS_AVAILABLE = False

ALLOWED_NEURAL_VOICES = {
    'zh-HK-WanLungNeural',
    'zh-HK-HiuMaanNeural',
    'zh-HK-HiuGaaiNeural',
    'zh-CN-YunyangNeural',
    'zh-CN-YunxiNeural',
    'zh-CN-XiaoxiaoNeural',
}

FEMALE_NAME_RE = re.compile(r'小姐|太太|太|女士|媽|妈|姐|妹|琳|美|芳|敏|婷|穎|颖|慧')

# Load faster-whisper in background so HTTP server starts immediately
_whisper_lock = threading.Lock()
_whisper_model = None
_whisper_ready = False
_whisper_available = False
_whisper_error = ''

try:
    import faster_whisper  # noqa: F401
    _whisper_available = True
except Exception as exc:
    _whisper_available = False
    _whisper_error = str(exc)


# Persistent background asyncio event loop for fast Edge Neural TTS
_edge_loop = None
_edge_loop_lock = threading.Lock()


def _get_edge_loop():
    global _edge_loop
    with _edge_loop_lock:
        if _edge_loop is None:
            loop = asyncio.new_event_loop()
            t = threading.Thread(target=loop.run_forever, daemon=True)
            t.start()
            _edge_loop = loop
        return _edge_loop


def _load_whisper_bg():
    global _whisper_model, _whisper_ready, _whisper_available, _whisper_error
    if not _whisper_available:
        return
    try:
        from faster_whisper import WhisperModel
        cores = os.cpu_count() or 8
        model = WhisperModel('base', device='cpu', compute_type='int8', cpu_threads=cores, local_files_only=True)
        with _whisper_lock:
            _whisper_model = model
            _whisper_ready = True
        print('[Voice] Local faster-whisper (base/int8, threads=%d) ready.' % cores, flush=True)
    except Exception as exc:
        with _whisper_lock:
            _whisper_available = False
            _whisper_ready = False
            _whisper_error = str(exc)
        print('[Voice] faster-whisper failed to load: %s' % exc, flush=True)


def _guess_audio_ext(content_type):
    ct = (content_type or '').lower()
    if 'wav' in ct:
        return '.wav'
    if 'mp4' in ct or 'm4a' in ct or 'aac' in ct:
        return '.mp4'
    if 'ogg' in ct:
        return '.ogg'
    if 'mpeg' in ct or 'mp3' in ct:
        return '.mp3'
    return '.webm'


def _clean_tts_text(text):
    s = str(text or '')
    s = re.sub(r'[*_`#>\[\]]+', ' ', s)
    s = re.sub(r'\s+', ' ', s).strip()
    return s[:900]


def _pick_tts_voice_and_rate(dialect, attitude):
    voice = 'Sinji' if dialect == 'hk' else 'Tingting'
    rate_map = {
        'cold': 210,
        'skeptical': 195,
        'hesitant': 180,
        'uninterested': 200,
        'proactive': 198,
    }
    rate = rate_map.get(attitude or '', 195)
    return voice, rate


def _pick_neural_voice_and_rate(dialect, attitude, client_name='', requested_voice='', gender=''):
    if requested_voice and requested_voice in ALLOWED_NEURAL_VOICES:
        voice = requested_voice
    else:
        g = str(gender or '').strip().lower()
        if g == 'f':
            is_female = True
        elif g == 'm':
            is_female = False
        else:
            is_female = bool(FEMALE_NAME_RE.search(str(client_name or '')))
        if dialect == 'hk':
            voice = 'zh-HK-HiuMaanNeural' if is_female else 'zh-HK-WanLungNeural'
        else:
            # Prefer natural conversational Yunxi over news-anchor Yunyang
            voice = 'zh-CN-XiaoxiaoNeural' if is_female else 'zh-CN-YunxiNeural'

    rate_map = {
        'cold': '+6%',
        'skeptical': '+2%',
        'hesitant': '-4%',
        'uninterested': '+3%',
        'proactive': '+4%',
    }
    rate = rate_map.get(attitude or '', '+0%')
    return voice, rate


def _synthesize_edge_tts(text, voice, rate):
    async def _run():
        comm = edge_tts.Communicate(text, voice=voice, rate=rate)
        data = bytearray()
        async for chunk in comm.stream():
            if chunk.get('type') == 'audio':
                data.extend(chunk.get('data', b''))
        return bytes(data)

    loop = _get_edge_loop()
    fut = asyncio.run_coroutine_threadsafe(_run(), loop)
    return fut.result(timeout=15)


def _sanitize_transcript_text(text):
    s = str(text or '')
    # Remove replacement chars and stray control characters
    s = s.replace('\uFFFD', '')
    s = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+', '', s)
    # Collapse runaway single-char repetitions (5+ identical chars -> 2)
    s = re.sub(r'(.)\1{4,}', r'\1\1', s)
    # Collapse runaway short-phrase repetitions (2-10 chars repeated 4+ times -> 1)
    s = re.sub(r'(.{2,10}?)\1{3,}', r'\1', s)
    return re.sub(r'\s+', ' ', s).strip()


def _domain_prompt(lang):
    if lang == 'zh-CN':
        return '港湾金融，周大福人寿，价值连承，匠心传承，实现率，偿付能力，返佣。'
    if lang == 'zh-HK':
        return '港灣金融，周大福人壽，價值連承，匠心傳承，實現率，償付能力，返佣，唔係，點解。'
    return '港灣金融，周大福人壽，價值連承，匠心傳承，實現率，償付能力，返佣。'


def _normalize_case_dict(raw):
    if not isinstance(raw, dict):
        return None
    title = str(raw.get('title') or '').strip()[:120]
    content = str(raw.get('content') or '').strip()[:12000]
    key_quote = str(raw.get('keyQuote') or '').strip()[:600]
    if not content and not key_quote:
        return None
    if not title:
        title = (content or key_quote).replace('\n', ' ')[:26]
    src_type = str(raw.get('sourceType') or 'text').strip()
    if src_type not in ('text', 'voice', 'audio_file', 'doc_file'):
        src_type = 'text'
    tags_raw = raw.get('tags') or []
    if isinstance(tags_raw, str):
        tags = [t.strip() for t in re.split(r'[,，、;\s]+', tags_raw) if t.strip()][:12]
    elif isinstance(tags_raw, list):
        tags = [str(t or '').strip() for t in tags_raw if str(t or '').strip()][:12]
    else:
        tags = []
    cid = str(raw.get('id') or '').strip()[:80]
    if not cid:
        import time
        cid = 'case_%d' % int(time.time() * 1000)
    import datetime
    now_iso = datetime.datetime.utcnow().strftime('%Y-%m-%dT%H:%M:%SZ')
    return {
        'id': cid,
        'title': title,
        'author': str(raw.get('author') or '').strip()[:60],
        'moduleId': str(raw.get('moduleId') or 'all').strip()[:60] or 'all',
        'clientType': str(raw.get('clientType') or '').strip()[:120],
        'sourceType': src_type,
        'content': content,
        'keyQuote': key_quote,
        'tags': tags,
        'enabled': True if raw.get('enabled') is None else bool(raw.get('enabled')),
        'createdAt': str(raw.get('createdAt') or now_iso)[:40],
        'updatedAt': str(raw.get('updatedAt') or now_iso)[:40],
    }


def _load_shared_cases():
    with _cases_lock:
        if not os.path.exists(CASES_FILE):
            return []
        try:
            with open(CASES_FILE, 'r', encoding='utf-8') as f:
                data = json.load(f)
            if not isinstance(data, list):
                return []
            return [c for c in (_normalize_case_dict(x) for x in data) if c is not None]
        except Exception as exc:
            print('[Cases] Failed to load shared_cases.json: %s' % exc, flush=True)
            return []


def _save_shared_cases(items):
    with _cases_lock:
        os.makedirs(os.path.dirname(CASES_FILE), exist_ok=True)
        tmp_path = CASES_FILE + '.tmp'
        with open(tmp_path, 'w', encoding='utf-8') as f:
            json.dump(items[:100], f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, CASES_FILE)


def _extract_pdf_bytes(doc_bytes, max_pages=60, max_chars=12000):
    doc = fitz.open(stream=doc_bytes, filetype='pdf')
    try:
        total_pages = len(doc)
        limit = min(total_pages, max_pages)
        parts = []
        total_len = 0
        truncated = total_pages > max_pages
        extracted_pages = 0
        for idx in range(limit):
            raw = doc[idx].get_text('text') or ''
            lines = [re.sub(r'[ \t]+', ' ', ln).strip() for ln in raw.splitlines()]
            cleaned = '\n'.join(ln for ln in lines if ln)
            if not cleaned:
                continue
            extracted_pages += 1
            block = ('[第 %d 頁]\n' % (idx + 1)) + cleaned if total_pages > 1 else cleaned
            if total_len + len(block) > max_chars:
                remain = max_chars - total_len
                if remain > 60:
                    parts.append(block[:remain])
                truncated = True
                break
            parts.append(block)
            total_len += len(block) + 2
        return '\n\n'.join(parts).strip(), total_pages, extracted_pages, truncated
    finally:
        doc.close()


def _ocr_pdf_bytes_macos(doc_bytes, max_pages=15, max_chars=12000):
    swift_code = r'''
import Foundation
import Vision
import AppKit

let args = Array(CommandLine.arguments.dropFirst())
var output: [[String: String]] = []
for path in args {
    guard let img = NSImage(contentsOfFile: path),
          let cgImg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        output.append(["path": path, "text": ""])
        continue
    }
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = true
    req.recognitionLanguages = ["zh-Hant", "zh-Hans", "en-US"]
    let handler = VNImageRequestHandler(cgImage: cgImg, options: [:])
    var lines: [String] = []
    do {
        try handler.perform([req])
        for obs in (req.results ?? []) {
            if let top = obs.topCandidates(1).first {
                let s = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
                if !s.isEmpty { lines.append(s) }
            }
        }
    } catch {}
    output.append(["path": path, "text": lines.joined(separator: "\n")])
}
if let data = try? JSONSerialization.data(withJSONObject: output, options: []),
   let str = String(data: data, encoding: .utf8) {
    print(str)
}
'''
    doc = fitz.open(stream=doc_bytes, filetype='pdf')
    try:
        total_pages = len(doc)
        limit = min(total_pages, max_pages)
        truncated = total_pages > max_pages
        with tempfile.TemporaryDirectory() as tmpdir:
            img_paths = []
            for idx in range(limit):
                pix = doc[idx].get_pixmap(dpi=160)
                p = os.path.join(tmpdir, 'page_%03d.png' % (idx + 1))
                pix.save(p)
                img_paths.append(p)
            script_path = os.path.join(tmpdir, 'ocr.swift')
            with open(script_path, 'w', encoding='utf-8') as sf:
                sf.write(swift_code)
            proc = subprocess.run(
                ['swift', script_path] + img_paths,
                capture_output=True,
                text=True,
                timeout=90,
            )
            if proc.returncode != 0 or not proc.stdout.strip():
                return '', total_pages, 0, truncated
            items = json.loads(proc.stdout.strip())
            parts = []
            total_len = 0
            ocr_pages = 0
            for idx, item in enumerate(items):
                page_txt = str(item.get('text') or '').strip()
                if not page_txt:
                    continue
                ocr_pages += 1
                block = ('[第 %d 頁]\n' % (idx + 1)) + page_txt if total_pages > 1 else page_txt
                if total_len + len(block) > max_chars:
                    remain = max_chars - total_len
                    if remain > 60:
                        parts.append(block[:remain])
                    truncated = True
                    break
                parts.append(block)
                total_len += len(block) + 2
            return '\n\n'.join(parts).strip(), total_pages, ocr_pages, truncated
    finally:
        doc.close()


def _extract_xml_paragraphs(xml_bytes):
    root = ET.fromstring(xml_bytes)
    lines = []
    for elem in root.iter():
        tag = elem.tag.split('}')[-1] if '}' in elem.tag else elem.tag
        if tag == 'p':
            runs = []
            for sub in elem.iter():
                stag = sub.tag.split('}')[-1] if '}' in sub.tag else sub.tag
                if stag == 't' and sub.text:
                    runs.append(sub.text)
            line = re.sub(r'\s+', ' ', ''.join(runs)).strip()
            if line:
                lines.append(line)
    return '\n'.join(lines)


def _extract_pptx_bytes(doc_bytes, max_chars=12000):
    slide_re = re.compile(r'^ppt/slides/slide(\d+)\.xml$')
    note_re = re.compile(r'^ppt/notesSlides/notesSlide(\d+)\.xml$')
    with zipfile.ZipFile(io.BytesIO(doc_bytes), 'r') as zf:
        slides = []
        notes = {}
        for name in zf.namelist():
            sm = slide_re.match(name)
            if sm:
                slides.append((int(sm.group(1)), name))
                continue
            nm = note_re.match(name)
            if nm:
                notes[int(nm.group(1))] = name
        slides.sort(key=lambda x: x[0])
        parts = []
        total_len = 0
        truncated = False
        for num, path in slides:
            slide_text = _extract_xml_paragraphs(zf.read(path))
            note_text = ''
            if num in notes:
                try:
                    note_text = _extract_xml_paragraphs(zf.read(notes[num]))
                except Exception:
                    note_text = ''
            # Drop lone trailing slide numbers common in PowerPoint notes
            if note_text and re.fullmatch(r'\d+', note_text.strip()):
                note_text = ''
            body_lines = []
            if slide_text:
                body_lines.append(slide_text)
            if note_text:
                body_lines.append('【備註】' + note_text)
            if not body_lines:
                continue
            block = ('[第 %d 張投影片]\n' % num) + '\n'.join(body_lines)
            if total_len + len(block) > max_chars:
                remain = max_chars - total_len
                if remain > 60:
                    parts.append(block[:remain])
                truncated = True
                break
            parts.append(block)
            total_len += len(block) + 2
        return '\n\n'.join(parts).strip(), len(slides), len(slides), truncated


class TrainerHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Expose-Headers', 'X-TTS-Engine, X-TTS-Voice')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def log_message(self, format, *args):
        print('[HTTP] ' + (format % args), flush=True)

    def _send_json(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == '/api/capabilities':
            self._send_json(200, {
                'ok': True,
                'appVersion': APP_VERSION,
                'localStt': _whisper_available,
                'whisperReady': _whisper_ready,
                'localTts': EDGE_TTS_AVAILABLE,
                'neuralTts': EDGE_TTS_AVAILABLE,
                'docExtract': True,
                'pdfExtract': PDF_EXTRACT_AVAILABLE,
                'pdfOcr': MAC_VISION_OCR_AVAILABLE,
                'pptxExtract': True,
                'qwenProxyReady': _qwen_proxy_ready,
                'qwenProxyPort': _qwen_proxy_port,
                'error': _whisper_error if not _whisper_available else '',
            })
            return
        if parsed.path == '/api/cases':
            self._send_json(200, {'ok': True, 'cases': _load_shared_cases()})
            return
        super().do_GET()

    def do_DELETE(self):
        parsed = urlparse(self.path)
        if parsed.path == '/api/cases':
            qs = parse_qs(parsed.query)
            target_id = (qs.get('id') or [''])[0].strip()
            if not target_id:
                self._send_json(400, {'ok': False, 'error': 'Missing case id'})
                return
            items = [c for c in _load_shared_cases() if c.get('id') != target_id]
            _save_shared_cases(items)
            print('[Cases] Deleted id=%s remaining=%d' % (target_id, len(items)), flush=True)
            self._send_json(200, {'ok': True, 'cases': items})
            return
        self._send_json(404, {'ok': False, 'error': 'Not found'})

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == '/api/stt':
            self._handle_stt(parsed)
            return
        if parsed.path == '/api/tts':
            self._handle_tts()
            return
        if parsed.path == '/api/cases':
            self._handle_case_upsert()
            return
        if parsed.path == '/api/cases/import':
            self._handle_cases_import()
            return
        if parsed.path == '/api/extract-doc':
            self._handle_extract_doc(parsed)
            return
        self._send_json(404, {'ok': False, 'error': 'Not found'})

    def _handle_extract_doc(self, parsed):
        length = int(self.headers.get('Content-Length', '0') or '0')
        if length <= 0:
            self._send_json(400, {'ok': False, 'error': 'Empty file payload'})
            return
        if length > 50 * 1024 * 1024:
            self._send_json(413, {'ok': False, 'error': '檔案超過 50MB 上限'})
            return
        doc_bytes = self.rfile.read(length)
        qs = parse_qs(parsed.query)
        req_ext = (qs.get('ext') or [''])[0].strip().lower().lstrip('.')
        if req_ext == 'ppt':
            self._send_json(400, {'ok': False, 'error': '不支援舊版 .ppt 格式，請先於 PowerPoint / Keynote 另存為 .pptx 或 .pdf'})
            return
        ext = req_ext
        if ext not in ('pdf', 'pptx'):
            if doc_bytes[:4] == b'%PDF':
                ext = 'pdf'
            elif doc_bytes[:4] == b'PK\x03\x04':
                ext = 'pptx'
            else:
                self._send_json(400, {'ok': False, 'error': '僅支援 PDF (.pdf) 或 PowerPoint (.pptx) 檔案'})
                return
        try:
            if ext == 'pdf':
                if not PDF_EXTRACT_AVAILABLE:
                    self._send_json(503, {'ok': False, 'error': '本機未安裝 PyMuPDF，請於設定填入 Gemini API Key 或安裝 pymupdf'})
                    return
                text, total_pages, extracted_pages, truncated = _extract_pdf_bytes(doc_bytes)
                engine = 'local-pymupdf'
                if not text.strip() and MAC_VISION_OCR_AVAILABLE:
                    try:
                        ocr_text, ocr_total, ocr_pages, ocr_trunc = _ocr_pdf_bytes_macos(doc_bytes)
                        if ocr_text.strip():
                            text = ocr_text
                            total_pages = ocr_total
                            extracted_pages = ocr_pages
                            truncated = ocr_trunc
                            engine = 'local-apple-vision-ocr'
                    except Exception as ocr_exc:
                        print('[Doc] macOS Vision OCR fallback failed: %s' % ocr_exc, flush=True)
                print('[Doc] pdf engine=%s pages=%d extracted=%d chars=%d truncated=%s' % (engine, total_pages, extracted_pages, len(text), truncated), flush=True)
                self._send_json(200, {
                    'ok': True,
                    'kind': 'pdf',
                    'pages': total_pages,
                    'extractedPages': extracted_pages,
                    'text': text,
                    'truncated': truncated,
                    'scanned': (not text.strip()),
                    'engine': engine,
                })
                return
            text, total_slides, extracted_slides, truncated = _extract_pptx_bytes(doc_bytes)
            print('[Doc] pptx slides=%d chars=%d truncated=%s' % (total_slides, len(text), truncated), flush=True)
            self._send_json(200, {
                'ok': True,
                'kind': 'pptx',
                'pages': total_slides,
                'extractedPages': extracted_slides,
                'text': text,
                'truncated': truncated,
                'scanned': False,
                'engine': 'local-pptx',
            })
        except zipfile.BadZipFile:
            self._send_json(400, {'ok': False, 'error': 'PPTX 檔案已損毀或並非有效的 .pptx 簡報'})
        except Exception as exc:
            self._send_json(500, {'ok': False, 'error': '解析檔案失敗：' + str(exc)[:160]})

    def _handle_case_upsert(self):
        length = int(self.headers.get('Content-Length', '0') or '0')
        if length <= 0 or length > 2 * 1024 * 1024:
            self._send_json(400, {'ok': False, 'error': 'Invalid payload size'})
            return
        try:
            payload = json.loads(self.rfile.read(length).decode('utf-8'))
        except Exception:
            self._send_json(400, {'ok': False, 'error': 'Invalid JSON'})
            return
        item = _normalize_case_dict(payload)
        if item is None:
            self._send_json(400, {'ok': False, 'error': 'Case content or keyQuote is required'})
            return
        items = _load_shared_cases()
        replaced = False
        for i, existing in enumerate(items):
            if existing.get('id') == item['id']:
                item['createdAt'] = existing.get('createdAt', item['createdAt'])
                items[i] = item
                replaced = True
                break
        if not replaced:
            items.insert(0, item)
        _save_shared_cases(items)
        print('[Cases] Upserted id=%s total=%d' % (item['id'], len(items)), flush=True)
        self._send_json(200, {'ok': True, 'case': item, 'cases': items})

    def _handle_cases_import(self):
        length = int(self.headers.get('Content-Length', '0') or '0')
        if length <= 0 or length > 5 * 1024 * 1024:
            self._send_json(400, {'ok': False, 'error': 'Invalid import size'})
            return
        try:
            payload = json.loads(self.rfile.read(length).decode('utf-8'))
        except Exception:
            self._send_json(400, {'ok': False, 'error': 'Invalid JSON'})
            return
        raw_list = payload.get('cases') if isinstance(payload, dict) else payload
        if not isinstance(raw_list, list):
            self._send_json(400, {'ok': False, 'error': 'Expected array of cases'})
            return
        items = _load_shared_cases()
        by_id = {c['id']: i for i, c in enumerate(items)}
        imported_count = 0
        for raw in raw_list:
            norm = _normalize_case_dict(raw)
            if norm is None:
                continue
            imported_count += 1
            if norm['id'] in by_id:
                items[by_id[norm['id']]] = norm
            else:
                items.insert(0, norm)
                by_id = {c['id']: i for i, c in enumerate(items)}
        _save_shared_cases(items)
        print('[Cases] Imported=%d total=%d' % (imported_count, len(items)), flush=True)
        self._send_json(200, {'ok': True, 'count': imported_count, 'cases': items})

    def _handle_stt(self, parsed):
        if not _whisper_available:
            self._send_json(503, {'ok': False, 'error': 'Local Whisper not available'})
            return

        length = int(self.headers.get('Content-Length', '0') or '0')
        if length <= 0:
            self._send_json(400, {'ok': False, 'error': 'Empty audio payload'})
            return
        if length > 50 * 1024 * 1024:
            self._send_json(413, {'ok': False, 'error': 'Audio too large'})
            return

        audio_bytes = self.rfile.read(length)
        qs = parse_qs(parsed.query)
        req_ext = (qs.get('ext') or [''])[0].strip().lower()
        if req_ext and not req_ext.startswith('.'):
            req_ext = '.' + req_ext
        ext = req_ext if req_ext in ALLOWED_STT_EXTS else _guess_audio_ext(self.headers.get('Content-Type', ''))
        lang = (qs.get('lang') or ['zh-HK'])[0]

        # Wait briefly if background loader is still finishing on very first request
        model = None
        with _whisper_lock:
            model = _whisper_model
        if model is None:
            for _ in range(30):
                threading.Event().wait(0.25)
                with _whisper_lock:
                    model = _whisper_model
                if model is not None or not _whisper_available:
                    break
        if model is None:
            self._send_json(503, {'ok': False, 'error': 'Whisper model still loading or unavailable'})
            return

        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tf:
                tmp_path = tf.name
                tf.write(audio_bytes)

            with _whisper_lock:
                segments, _info = model.transcribe(
                    tmp_path,
                    language='zh',
                    vad_filter=True,
                    vad_parameters={'min_silence_duration_ms': 600, 'max_speech_duration_s': 24},
                    beam_size=2,
                    best_of=2,
                    condition_on_previous_text=False,
                    without_timestamps=False,
                    compression_ratio_threshold=2.2,
                    log_prob_threshold=-1.0,
                    no_speech_threshold=0.6,
                    repetition_penalty=1.15,
                    hallucination_silence_threshold=1.5,
                    initial_prompt=_domain_prompt(lang),
                )
                clean_parts = []
                for seg in segments:
                    cr = getattr(seg, 'compression_ratio', 0.0) or 0.0
                    nsp = getattr(seg, 'no_speech_prob', 0.0) or 0.0
                    alp = getattr(seg, 'avg_logprob', 0.0) or 0.0
                    if cr > 2.4:
                        continue
                    if nsp > 0.78 and alp < -1.05:
                        continue
                    seg_txt = _sanitize_transcript_text(getattr(seg, 'text', ''))
                    if seg_txt:
                        clean_parts.append(seg_txt)
                text = _sanitize_transcript_text(''.join(clean_parts))

                # Retry once without aggressive VAD if valid audio came back empty
                if not text and len(audio_bytes) > 2000:
                    segments_fb, _info_fb = model.transcribe(
                        tmp_path,
                        language='zh',
                        vad_filter=False,
                        beam_size=2,
                        best_of=2,
                        condition_on_previous_text=False,
                        without_timestamps=False,
                        no_speech_threshold=0.85,
                        repetition_penalty=1.15,
                        initial_prompt=_domain_prompt(lang),
                    )
                    fb_parts = []
                    for seg in segments_fb:
                        if (getattr(seg, 'compression_ratio', 0.0) or 0.0) > 2.4:
                            continue
                        seg_txt = _sanitize_transcript_text(getattr(seg, 'text', ''))
                        if seg_txt:
                            fb_parts.append(seg_txt)
                    text = _sanitize_transcript_text(''.join(fb_parts))

            print('[STT] bytes=%d lang=%s chars=%d' % (len(audio_bytes), lang, len(text)), flush=True)
            self._send_json(200, {'ok': True, 'text': text})
        except Exception as exc:
            self._send_json(500, {'ok': False, 'error': str(exc)})
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    def _handle_tts(self):
        if not EDGE_TTS_AVAILABLE and not LOCAL_TTS_AVAILABLE:
            self._send_json(503, {'ok': False, 'error': 'No TTS engine available'})
            return

        length = int(self.headers.get('Content-Length', '0') or '0')
        if length <= 0:
            self._send_json(400, {'ok': False, 'error': 'Empty TTS request'})
            return

        try:
            payload = json.loads(self.rfile.read(length).decode('utf-8'))
        except Exception:
            self._send_json(400, {'ok': False, 'error': 'Invalid JSON'})
            return

        text = _clean_tts_text(payload.get('text', ''))
        if not text:
            self._send_json(400, {'ok': False, 'error': 'Empty text'})
            return

        dialect = payload.get('dialect', 'mainland')
        attitude = payload.get('attitude', 'hesitant')
        client_name = payload.get('clientName', '')
        requested_voice = payload.get('voiceId', '')
        gender = str(payload.get('gender', '')).strip().lower()

        # Primary & ONLY backend engine: Microsoft Edge Neural human voices (NO robotic macOS say fallback)
        if EDGE_TTS_AVAILABLE:
            n_voice, n_rate = _pick_neural_voice_and_rate(dialect, attitude, client_name, requested_voice, gender)
            mp3_bytes = b''
            for attempt in range(3):
                try:
                    mp3_bytes = _synthesize_edge_tts(text, n_voice, n_rate)
                    if mp3_bytes and len(mp3_bytes) > 500:
                        break
                except Exception as exc:
                    print('[TTS] edge-tts attempt %d failed (%s): %s' % (attempt + 1, n_voice, exc), flush=True)
                    threading.Event().wait(0.25)
            if mp3_bytes and len(mp3_bytes) > 500:
                print('[TTS] engine=edge-neural voice=%s bytes=%d' % (n_voice, len(mp3_bytes)), flush=True)
                self.send_response(200)
                self.send_header('Content-Type', 'audio/mpeg')
                self.send_header('Content-Length', str(len(mp3_bytes)))
                self.send_header('X-TTS-Engine', 'edge-neural')
                self.send_header('X-TTS-Voice', n_voice)
                self.end_headers()
                self.wfile.write(mp3_bytes)
                return

        self._send_json(503, {'ok': False, 'error': '真人神經語音暫無法連線（已停用機器人聲回退）'})


def _is_allowed_qwen_ws_url(url_str):
    try:
        parsed = urlparse(str(url_str or '').strip())
    except Exception:
        return False
    if parsed.scheme != 'wss':
        return False
    host = (parsed.hostname or '').lower()
    return host.endswith('.aliyuncs.com') and len(host) > len('.aliyuncs.com')


def _start_qwen_ws_relay(base_port):
    global _qwen_proxy_ready, _qwen_proxy_port
    if not _websockets_available:
        print('[QwenRelay] websockets package not installed; local relay disabled.', flush=True)
        return

    async def _handle_client(client_ws):
        upstream = None
        try:
            raw_init = await asyncio.wait_for(client_ws.recv(), timeout=10.0)
            init_msg = json.loads(raw_init) if isinstance(raw_init, str) else {}
            if init_msg.get('type') != 'proxy.connect':
                await client_ws.send(json.dumps({'type': 'proxy.error', 'message': 'Missing proxy.connect handshake'}))
                return
            target_url = str(init_msg.get('url') or '').strip()
            api_key = str(init_msg.get('apiKey') or '').strip()
            if not _is_allowed_qwen_ws_url(target_url):
                await client_ws.send(json.dumps({'type': 'proxy.error', 'message': 'Disallowed upstream host (only wss://*.aliyuncs.com allowed)'}))
                return
            if not api_key:
                await client_ws.send(json.dumps({'type': 'proxy.error', 'message': 'Missing DashScope API Key'}))
                return

            headers = {'Authorization': 'Bearer ' + api_key}
            connect_fn = websockets.connect
            try:
                from websockets.asyncio.client import connect as async_connect
                connect_fn = async_connect
            except Exception:
                pass

            try:
                upstream = await connect_fn(target_url, additional_headers=headers, max_size=8 * 1024 * 1024)
            except TypeError:
                upstream = await connect_fn(target_url, extra_headers=headers, max_size=8 * 1024 * 1024)

            await client_ws.send(json.dumps({'type': 'proxy.connected', 'url': target_url}))
            print('[QwenRelay] Connected upstream host=%s' % (urlparse(target_url).hostname or ''), flush=True)

            async def _pump(src, dst, direction='in'):
                skip_types = {
                    'session.output_audio.delta',
                    'response.audio.delta',
                    'response.output_audio.delta',
                    'session.input_audio.append',
                    'input_audio_buffer.append',
                }
                try:
                    async for msg in src:
                        if isinstance(msg, str):
                            try:
                                parsed_msg = json.loads(msg)
                                ev_type = str(parsed_msg.get('type') or '')
                                if ev_type not in skip_types:
                                    if direction == 'out':
                                        sess_obj = parsed_msg.get('session') or {}
                                        if ev_type == 'session.update':
                                            print('[QwenRelay] -> session.update voice=%s model=%s delegation=%s' % (
                                                sess_obj.get('voice'), sess_obj.get('model'), sess_obj.get('delegation')
                                            ), flush=True)
                                        elif ev_type == 'session.item.create':
                                            print('[QwenRelay] -> session.item.create role=%s' % (
                                                (parsed_msg.get('item') or {}).get('role')
                                            ), flush=True)
                                    else:
                                        if ev_type in ('session.created', 'session.updated'):
                                            sess_obj = parsed_msg.get('session') or {}
                                            print('[QwenRelay] <- %s voice=%s model=%s turn_detection=%s' % (
                                                ev_type, sess_obj.get('voice'), sess_obj.get('model'), sess_obj.get('turn_detection')
                                            ), flush=True)
                                        else:
                                            safe = {k: v for k, v in parsed_msg.items() if k not in ('audio', 'delta')}
                                            snippet = json.dumps(safe, ensure_ascii=False)[:320]
                                            print('[QwenRelay] <- %s: %s' % (ev_type or 'unknown', snippet), flush=True)
                            except Exception:
                                pass
                        await dst.send(msg)
                except Exception:
                    pass

            t1 = asyncio.create_task(_pump(client_ws, upstream, direction='out'))
            t2 = asyncio.create_task(_pump(upstream, client_ws, direction='in'))
            done, pending = await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_COMPLETED)
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
        except Exception as exc:
            try:
                await client_ws.send(json.dumps({'type': 'proxy.error', 'message': str(exc)[:180]}))
            except Exception:
                pass
        finally:
            if upstream is not None:
                try:
                    await upstream.close()
                except Exception:
                    pass

    def _run_loop():
        global _qwen_proxy_ready, _qwen_proxy_port
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)

        serve_fn = websockets.serve
        try:
            from websockets.asyncio.server import serve as async_serve
            serve_fn = async_serve
        except Exception:
            pass

        async def _boot():
            global _qwen_proxy_ready, _qwen_proxy_port
            for candidate_port in (base_port + 1, base_port + 2):
                try:
                    srv = await serve_fn(_handle_client, '127.0.0.1', candidate_port, max_size=8 * 1024 * 1024)
                    _qwen_proxy_port = candidate_port
                    _qwen_proxy_ready = True
                    print('[QwenRelay] Listening at ws://127.0.0.1:%d/qwen-live' % candidate_port, flush=True)
                    await srv.wait_closed()
                    return
                except OSError:
                    continue
            print('[QwenRelay] Could not bind relay port near %d.' % base_port, flush=True)

        try:
            loop.run_until_complete(_boot())
        except Exception as exc:
            print('[QwenRelay] Relay stopped: %s' % exc, flush=True)

    threading.Thread(target=_run_loop, daemon=True).start()


def main():
    parser = argparse.ArgumentParser(description='Harbour Finance Sales Roleplay Trainer Server')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--host', default='127.0.0.1')
    args = parser.parse_args()

    threading.Thread(target=_load_whisper_bg, daemon=True).start()
    _start_qwen_ws_relay(args.port)

    handler = functools.partial(TrainerHandler, directory=BASE_DIR)
    server = ThreadingHTTPServer((args.host, args.port), handler)
    print('Serving Harbour Finance Trainer at http://localhost:%d/index.html' % args.port, flush=True)
    print('Capabilities: localStt=%s, localTts=%s, neuralTts=%s' % (_whisper_available, LOCAL_TTS_AVAILABLE, EDGE_TTS_AVAILABLE), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nShutting down server.', flush=True)
        server.server_close()


if __name__ == '__main__':
    main()
