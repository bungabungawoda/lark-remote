import { registerApp } from '@larksuite/channel';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { AppConfigSchema } from './index.js';
import { needsQrImage, renderQrImage, renderTerminalQr } from './qr.js';
import { bestEffortUnlink } from '../common/fs.js';
import { atomicWrite } from '../persistence/atomic-write.js';

interface WizardResult {
  appId: string;
  appSecret: string;
}

interface QrCodeInfo {
  url: string;
  expireIn: number;
}

/** Where the fallback QR image is written (next to the config it will seed). */
const QR_IMAGE_NAME = 'qr-code.gif';

/**
 * Print the scan-to-create QR code. — The terminal symbol uses full blocks on Windows (half blocks there often
 * render wrong and cannot be scanned); the image file is offered whenever the terminal cannot show a trustwo…
 */
function printRegistrationQr(info: QrCodeInfo, imagePath: string): boolean {
  console.log('请用飞书 App 扫描以下二维码完成应用创建：\n');

  const qr = renderTerminalQr(info.url, { columns: process.stdout.columns });
  if (qr) console.log(`${qr.text}\n`);
  else console.log('（当前终端太窄，二维码显示不下：可拉宽窗口重试，或扫下面的图片）\n');

  let wroteImage = false;
  if (needsQrImage(qr)) {
    try {
      fs.mkdirSync(path.dirname(imagePath), { recursive: true });
      fs.writeFileSync(imagePath, renderQrImage(info.url));
      wroteImage = true;
      console.log(`二维码图片：${imagePath}（或用图片查看器打开后扫码）`);
    } catch (err) {
      console.log(`二维码图片写入失败：${String(err)}`);
    }
  }

  const mins = Math.max(1, Math.round(info.expireIn / 60));
  console.log(`\n二维码有效期：约 ${mins} 分钟`);
  console.log(`也可以直接在浏览器打开：${info.url}\n`);
  return wroteImage;
}

/** Run the QR-code registration wizard. */
async function runRegistrationWizard(configPath: string): Promise<WizardResult> {
  console.log('\n[lark-remote] 未检测到飞书应用配置，进入扫码创建向导。\n');

  const imagePath = path.join(path.dirname(configPath), QR_IMAGE_NAME);
  let wroteImage = false;
  try {
    const result = await registerApp({
      source: 'lark-remote',
      onQRCodeReady: (info) => {
        wroteImage = printRegistrationQr(info, imagePath);
      },
      onStatusChange: (info) => {
        if (info.status === 'domain_switched') {
          console.log('识别到国际版租户，已切换到 larksuite.com 域名。');
        } else if (info.status === 'slow_down') {
          console.log('轮询速度过快，已自动降速。');
        }
      },
    });

    console.log('\n✓ 应用创建成功');
    console.log(`  App ID:  ${result.client_id}`);
    if (result.user_info?.tenant_brand) {
      console.log(`  Tenant:  ${result.user_info.tenant_brand}`);
    }
    console.log('');

    return { appId: result.client_id, appSecret: result.client_secret };
  } finally {
    if (wroteImage) bestEffortUnlink(imagePath);
  }
}

function isInteractiveTerminal(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/** True when the config file already has non-empty feishu credentials. */
function hasFeishuCredentials(configPath: string): boolean {
  if (!fs.existsSync(configPath)) return false;
  let parsed: unknown;
  try {
    parsed = YAML.parse(fs.readFileSync(configPath, 'utf-8'));
  } catch {
    return false;
  }
  const feishu = (parsed as { feishu?: { appId?: string; appSecret?: string } } | null)?.feishu;
  return Boolean(feishu && feishu.appId && feishu.appSecret);
}

/** Persist a full config file seeded with the given feishu credentials. */
function writeConfigWithCredentials(configPath: string, appId: string, appSecret: string): void {
  const config = AppConfigSchema.parse({ feishu: { appId, appSecret } });
  atomicWrite(configPath, YAML.stringify(config));
}

/** Ensure a usable config exists before `loadConfig` is called. */
export async function ensureConfig(configPath: string): Promise<void> {
  if (hasFeishuCredentials(configPath)) return;

  if (!isInteractiveTerminal()) return;

  const { appId, appSecret } = await runRegistrationWizard(configPath);
  writeConfigWithCredentials(configPath, appId, appSecret);
  console.log(`[lark-remote] 凭证已写入 ${configPath}，继续启动...\n`);
}
