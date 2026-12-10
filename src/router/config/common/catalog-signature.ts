/** 目录签名：判断「后台探测后要不要把新清单刷回已发出的 /config 卡」。 */
import type { ConfigField } from '../types.js';

/** 把 string / {text,value} 两种选项形态归一成可比较的字符串。 */
function optionKey(option: string | { text: string; value: string }): string {
  return typeof option === 'string'
    ? `${option}\u0000${option}`
    : `${option.value}\u0000${option.text}`;
}

/** 计算一次目录签名。相同的用户可见清单恒返回相同字符串。 */
export function catalogSignature(fields: readonly ConfigField[]): string {
  const selects = fields
    .filter((field) => field.type === 'select' && field.options !== undefined)
    .map((field) => ({
      key: field.key,
      options: field.options!.map(optionKey).sort(),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  return JSON.stringify(selects);
}
