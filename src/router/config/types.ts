/** 每个 agent 一份的 /config 卡字段契约；router 按 `getConfigBuilder(agent)` 分派。 */

import type { AppConfig } from '../../config/index.js';

/** A select option with separate display text and config value. */
export interface SelectOption {
  text: string;
  value: string;
}

/** A single field descriptor in the /config card. */
export interface ConfigField {
  key: string;
  label: string;
  /** 控件形态，`common/render.ts` 一一对应：select=下拉、input=文本框、 note=纯说明行。 */
  type: 'select' | 'input' | 'note';
  /** select 选项：字符串即 text=value，或 {text,value} 分离显示与配置值。 */
  options?: readonly (string | SelectOption)[];
  /** 覆盖卡片回显值（优先于 getConfigValue）。 */
  currentValue?: string;
}

/** 字段声明 + 变更处理。buildFields 在每次渲染时调用；handleFieldChange
 *  只返回补丁，由 router 应用到 pendingConfig。 */
export interface AgentConfigCardBuilder {
  buildFields(displayConfig: AppConfig): ConfigField[];

  /** @returns 待应用补丁；caller 通过 setNestedValue 落到 pendingConfig。 */
  handleFieldChange(
    key: string,
    value: unknown,
    config: AppConfig,
  ): Array<{ key: string; value: unknown }>;

  /** 后台重取动态目录；发卡读缓存，router 按 `catalogSignature` 决定是否补刷。
   *  `force` 绕过冷却（刷新按钮 / 打开 /config）。失败保留上次成功清单。 */
  refreshCatalogs?(options: { force: boolean; config: AppConfig }): Promise<void>;

  /** DSH 专用预取：按 host 缓存，`force` 打开卡片时强制刷新；失败静默回退
   *  固定兜底。由 `prefetchConfigCardCatalogs` 单独调度，不是接入模板。 */
  prefetch?(
    host?: string,
    token?: string,
    credentialsFile?: string,
    options?: { force?: boolean },
  ): Promise<void>;
}
