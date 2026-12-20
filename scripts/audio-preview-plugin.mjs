import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT_DIR, 'audio-raw');
const ASSETS_DIR = path.join(ROOT_DIR, 'public', 'assets');
const PREVIEW_HTML_PATH = path.join(__dirname, 'audio-preview.html');

const AUDIO_CATALOG = [
  { key: 'sfx_horn_normal', label: '普通电鸡喇叭', desc: '中等音高的短“嘀”', category: 'horn', loop: false },
  { key: 'sfx_horn_sidewalk', label: '人行道电鸡喇叭', desc: '急促“嘀嘀”两声（比普通高一点）', category: 'horn', loop: false },
  { key: 'sfx_horn_wrong_way', label: '逆行电鸡喇叭', desc: '尖锐刺耳的警示喇叭', category: 'horn', loop: false },
  { key: 'sfx_horn_delivery', label: '外卖“新订单”提示', desc: '轻快原创两音“叮咚”', category: 'horn', loop: false },
  { key: 'sfx_horn_red_light', label: '闯红灯群鸣笛', desc: '多音高喇叭此起彼伏乱按', category: 'horn', loop: false },
  { key: 'sfx_horn_passenger', label: '载人电鸡喇叭', desc: '低沉、慢吞吞的喇叭', category: 'horn', loop: false },
  { key: 'sfx_horn_cargo', label: '拉货电鸡喇叭', desc: '比载人的更低更闷的喇叭', category: 'horn', loop: false },
  { key: 'sfx_horn_raincoat', label: '雨衣电鸡风声+喇叭', desc: '暴雨中出场时播放', category: 'horn', loop: false },
  { key: 'sfx_horn_boss', label: 'Boss 电鸡之王警报', desc: 'Boss 出场与每轮横扫冲刺', category: 'horn', loop: false },
  { key: 'sfx_bike_dj', label: '音响电鸡 DJ', desc: '循环播放，按距离渐变音量', category: 'loop', loop: true },
  { key: 'sfx_rain_loop', label: '暴雨雨声环境音', desc: '暴雨事件期间无缝循环播放', category: 'loop', loop: true },
  { key: 'sfx_pickup', label: '捡到道具', desc: '上扬的“叮”', category: 'gameplay', loop: false },
  { key: 'sfx_event_alert', label: '随机事件警报', desc: '短促但不吓人的提示警报', category: 'gameplay', loop: false },
  { key: 'sfx_finish_subway', label: '到达地铁口', desc: '原创“叮—咚”两音到站提示', category: 'gameplay', loop: false },
  { key: 'sfx_fail', label: '失败结局', desc: '像长号泄气的下滑音“哇哇哇——”', category: 'gameplay', loop: false },
  { key: 'sfx_shout', label: '喊话“看路啊！”', desc: '按空格喊话时播放', category: 'gameplay', loop: false },
  { key: 'sfx_hit', label: '被撞音效', desc: '卡通“咚”+惨叫', category: 'gameplay', loop: false },
  { key: 'sfx_helmet_block', label: '头盔挡撞', desc: '金属/塑料“哐当”抵挡声', category: 'gameplay', loop: false },
  { key: 'sfx_near_miss', label: '擦肩而过', desc: '触发“好险！+10”时的“嗖”', category: 'gameplay', loop: false },
  { key: 'sfx_cargo_drop', label: '货物掉落', desc: '拉货电鸡掉货砸地声', category: 'gameplay', loop: false },
];

const SAFE_MP3_RE = /^[a-zA-Z0-9_-]+\.mp3$/;

function getRawStems() {
  const stems = new Set();
  if (!fs.existsSync(RAW_DIR)) return stems;
  for (const entry of fs.readdirSync(RAW_DIR, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name);
    if (!ext) continue;
    stems.add(path.basename(entry.name, ext));
  }
  return stems;
}

function buildAudioList() {
  const rawStems = getRawStems();
  const knownKeys = new Set(AUDIO_CATALOG.map((item) => item.key));

  const items = AUDIO_CATALOG.map((meta) => {
    const filePath = path.join(ASSETS_DIR, `${meta.key}.mp3`);
    const ready = fs.existsSync(filePath);
    const sizeBytes = ready ? fs.statSync(filePath).size : 0;
    return {
      ...meta,
      ready,
      hasRaw: rawStems.has(meta.key),
      sizeBytes,
      url: ready ? `/__audio-preview/file/${meta.key}.mp3` : null,
    };
  });

  if (fs.existsSync(ASSETS_DIR)) {
    const extraFiles = fs
      .readdirSync(ASSETS_DIR, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.mp3'))
      .map((e) => path.basename(e.name, '.mp3'))
      .filter((stem) => !knownKeys.has(stem))
      .sort();

    for (const key of extraFiles) {
      const filePath = path.join(ASSETS_DIR, `${key}.mp3`);
      items.push({
        key,
        label: key,
        desc: 'public/assets/ 中的额外音频',
        category: 'extra',
        loop: false,
        ready: true,
        hasRaw: rawStems.has(key),
        sizeBytes: fs.statSync(filePath).size,
        url: `/__audio-preview/file/${key}.mp3`,
      });
    }
  }

  return items;
}

/**
 * Dev-only Vite plugin providing /audio-preview and its JSON/file endpoints.
 * Completely excluded from production builds (apply: 'serve').
 */
export function audioPreviewPlugin() {
  return {
    name: 'dev-audio-preview',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqUrl = (req.url || '').split('?')[0];

        if (reqUrl === '/audio-preview' || reqUrl === '/audio-preview/' || reqUrl === '/audio-preview.html') {
          const html = fs.readFileSync(PREVIEW_HTML_PATH, 'utf8');
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(html);
          return;
        }

        if (reqUrl === '/__audio-preview/list') {
          const payload = JSON.stringify({ items: buildAudioList() });
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(payload);
          return;
        }

        if (reqUrl.startsWith('/__audio-preview/file/')) {
          const fileName = decodeURIComponent(reqUrl.slice('/__audio-preview/file/'.length));
          if (!SAFE_MP3_RE.test(fileName)) {
            res.statusCode = 400;
            res.end('Invalid filename');
            return;
          }
          const fullPath = path.join(ASSETS_DIR, fileName);
          if (!fs.existsSync(fullPath)) {
            res.statusCode = 404;
            res.end('Not found');
            return;
          }
          const stat = fs.statSync(fullPath);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'audio/mpeg');
          res.setHeader('Content-Length', String(stat.size));
          res.setHeader('Cache-Control', 'no-store');
          fs.createReadStream(fullPath).pipe(res);
          return;
        }

        next();
      });

      const originalPrintUrls = server.printUrls.bind(server);
      server.printUrls = () => {
        originalPrintUrls();
        const localUrl = server.resolvedUrls?.local?.[0];
        if (localUrl) {
          server.config.logger.info(`  ➜  Audio:   ${localUrl}audio-preview`);
        }
      };
    },
  };
}
