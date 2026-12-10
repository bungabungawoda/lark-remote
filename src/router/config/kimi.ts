/** Kimi config builder — builds fields and handles field changes for Kimi agent. */

import {
  loadKimiConfig,
  loadKimiConfigAsync,
  KIMI_THINKING_EFFORTS,
  FALLBACK_EFFORTS,
  type KimiThinkingEffort,
} from '../../config/kimi-config.js';
import type { AgentConfigCardBuilder, ConfigField, SelectOption } from './types.js';
import { DEFAULT_TURN_IDLE_TIMEOUT_MINUTES, type AppConfig } from '../../config/index.js';
import { effortResetPatch, pickMiddleValue } from './common/model-patch.js';
import { turnIdleTimeoutField } from './common/turn-idle.js';
import { selectField } from './common/fields.js';

const PERMISSION_MODE_OPTIONS: SelectOption[] = [
  // kimi 0.40.0 起官方语义：manual=始终询问 / yolo=必要时询问 / auto=完全自动
  { text: 'manual（始终询问）', value: 'manual' },
  { text: 'auto（完全自动）', value: 'auto' },
  { text: 'yolo（必要时询问）', value: 'yolo' },
];

export class KimiConfigBuilder implements AgentConfigCardBuilder {
  async refreshCatalogs(): Promise<void> {
    await loadKimiConfigAsync();
  }

  buildFields(displayConfig: AppConfig): ConfigField[] {
    // Kimi 配置字段 - 动态从 `kimi provider list --json` 获取模型列表
    const kimiCfg = loadKimiConfig();
    const currentModel = displayConfig.agents?.kimi?.model ?? kimiCfg.currentModel;
    const currentThinking = displayConfig.agents?.kimi?.thinkingEffort ?? 'max';
    const currentPermissionMode = displayConfig.agents?.kimi?.permissionMode ?? 'manual';
    const currentTurnIdleTimeoutMinutes =
      displayConfig.agents?.kimi?.acp?.turnIdleTimeoutMinutes ?? DEFAULT_TURN_IDLE_TIMEOUT_MINUTES;
    return [
      selectField('agents.kimi.model', '使用模型', kimiCfg.modelOptions, currentModel),
      // Layer 3: 最后一道过滤，UI 只展示 schema 枚举内的档位
      selectField(
        'agents.kimi.thinkingEffort',
        '推理强度',
        (kimiCfg.modelEfforts[currentModel] ?? [...FALLBACK_EFFORTS]).filter(
          (e): e is KimiThinkingEffort => (KIMI_THINKING_EFFORTS as readonly string[]).includes(e),
        ),
        currentThinking,
      ),
      selectField(
        'agents.kimi.permissionMode',
        '权限模式',
        PERMISSION_MODE_OPTIONS,
        currentPermissionMode,
      ),
      turnIdleTimeoutField('agents.kimi.acp.turnIdleTimeoutMinutes', currentTurnIdleTimeoutMinutes),
    ];
  }

  handleFieldChange(
    key: string,
    value: unknown,
    config: AppConfig,
  ): Array<{ key: string; value: unknown }> {
    const patches: Array<{ key: string; value: unknown }> = [{ key, value }];
    // model 变更时，若当前档位不被新模型支持，重置到新模型支持的合法档位
    if (key === 'agents.kimi.model' && typeof value === 'string') {
      const effortPatch = this.thinkingEffortPatchForModel(config, value);
      if (effortPatch) patches.push(effortPatch);
    }
    return patches;
  }

  /**
   * 切到 newModel 后的档位补丁（参照 codex effortPatchForModel 语义）：- 当前档位仍被新模型支持 →
   * 不产出补丁；- 否则优先 modelEfforts[newModel] 中位 (len-1)/2；-…
   */
  private thinkingEffortPatchForModel(
    config: AppConfig,
    newModel: string,
  ): { key: string; value: string | undefined } | null {
    const kimiCfg = loadKimiConfig();
    return effortResetPatch(
      'agents.kimi.thinkingEffort',
      config.agents?.kimi?.thinkingEffort as string | undefined,
      kimiCfg.modelEfforts[newModel] ?? [...FALLBACK_EFFORTS],
      kimiCfg.modelDefaultEfforts?.[newModel] ?? pickMiddleValue(FALLBACK_EFFORTS),
    );
  }
}
