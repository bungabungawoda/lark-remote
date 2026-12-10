/** Codex config builder — builds fields and handles field changes for Codex agent. */

import {
  loadCodexConfig,
  getReasoningEffortOptions,
  getDefaultReasoningEffort,
  loadCodexCatalogModelsAsync,
  refreshCodexEndpointModels,
} from '../../config/codex-config.js';
import type { AgentConfigCardBuilder, ConfigField } from './types.js';
import { DEFAULT_TURN_IDLE_TIMEOUT_MINUTES, type AppConfig } from '../../config/index.js';
import { effortResetPatch, resetModelPatch } from './common/model-patch.js';
import { turnIdleTimeoutField } from './common/turn-idle.js';
import { inputField, selectField } from './common/fields.js';

export class CodexConfigBuilder implements AgentConfigCardBuilder {
  async refreshCatalogs(): Promise<void> {
    // 两种目录互斥（catalog 模式不读自定义端点），都探一次代价很低：
    // 不匹配的那条会在入口短路，不 spawn、不发请求。
    await Promise.all([loadCodexCatalogModelsAsync(), refreshCodexEndpointModels()]);
  }

  buildFields(displayConfig: AppConfig): ConfigField[] {
    // 从 codex config.toml 动态读取 provider 和 model
    const codexCfg = loadCodexConfig();
    const currentModelProvider =
      displayConfig.agents?.codex?.modelProvider ?? codexCfg.currentProvider;
    const currentCodexModel = displayConfig.agents?.codex?.model ?? codexCfg.currentModel;
    const currentReasoningEffort =
      displayConfig.agents?.codex?.reasoningEffort ?? getDefaultReasoningEffort(currentCodexModel);

    // 传入当前 provider 过滤模型列表
    const codexModelOptions = codexCfg.modelOptions(currentModelProvider);
    const isCustomModel = currentCodexModel && !codexModelOptions.includes(currentCodexModel);

    // 审批策略与沙箱模式由 CodexAppServerRunner 读取（Codex 官方枚举标准值）。
    // Approval policy (Codex 官方 AskForApproval 标准值；on-request 为 codex 默认)
    const currentApprovalPolicy = displayConfig.agents?.codex?.approvalPolicy ?? 'on-request';
    // Sandbox mode (Codex 官方 SandboxMode 标准值；默认 workspace-write)
    const currentSandbox = displayConfig.agents?.codex?.sandbox ?? 'workspace-write';
    const currentTurnIdleTimeoutMinutes =
      displayConfig.agents?.codex?.appServer?.turnIdleTimeoutMinutes ??
      DEFAULT_TURN_IDLE_TIMEOUT_MINUTES;
    return [
      selectField(
        'agents.codex.modelProvider',
        'Codex Provider',
        codexCfg.providerNames,
        currentModelProvider,
      ),
      selectField('agents.codex.model', '使用模型', codexModelOptions, currentCodexModel),
      // 自定义模型名输入框（与 Claude 一致的行为）
      inputField('agents.codex.model', '自定义模型名', isCustomModel ? currentCodexModel : ''),
      // 档位按目录实际声明透传：codex 支持 none/Custom，不再按标准枚举过滤
      selectField(
        'agents.codex.reasoningEffort',
        '推理强度',
        getReasoningEffortOptions(currentCodexModel),
        currentReasoningEffort,
      ),
      selectField(
        'agents.codex.approvalPolicy',
        '审批策略',
        ['untrusted', 'on-request', 'never'],
        currentApprovalPolicy,
      ),
      selectField(
        'agents.codex.sandbox',
        '沙箱模式',
        ['read-only', 'workspace-write', 'danger-full-access'],
        currentSandbox,
      ),
      turnIdleTimeoutField(
        'agents.codex.appServer.turnIdleTimeoutMinutes',
        currentTurnIdleTimeoutMinutes,
      ),
    ];
  }

  handleFieldChange(
    key: string,
    value: unknown,
    config: AppConfig,
  ): Array<{ key: string; value: unknown }> {
    const patches: Array<{ key: string; value: unknown }> = [];

    patches.push({ key, value });

    // provider 变更时，重置 model 为新 provider 的首个模型
    if (key === 'agents.codex.modelProvider' && typeof value === 'string') {
      const codexCfg = loadCodexConfig();
      const currentModel = config.agents?.codex?.model as string | undefined;
      const modelPatch = resetModelPatch(
        'agents.codex.model',
        currentModel,
        codexCfg.modelOptions(value),
      );
      if (modelPatch) {
        patches.push(modelPatch);
        const replacedModel = modelPatch.value as string;
        // provider 切换自动替换模型后，必须对替换后的模型执行
        // 同样的档位校验——否则旧模型支持的档位会原样留在卡片/透传给不支持它的模型
        // （codex 只在会话中 with_model 时钳制，session 创建路径不钳制）。
        const effortPatch = this.effortPatchForModel(config, replacedModel);
        if (effortPatch) patches.push(effortPatch);
      }
    }

    // model 变更时，若当前档位不被新模型支持，按 codex with_model 语义重置
    if (key === 'agents.codex.model' && typeof value === 'string') {
      const effortPatch = this.effortPatchForModel(config, value);
      if (effortPatch) patches.push(effortPatch);
    }

    return patches;
  }

  /**
   * 按 codex with_model 语义（core/src/session/turn_context.rs:255-269）计算切到 newModel 后的档位补丁：-
   * 当前档位仍被新模型支持 → 不产出补丁；- 否则优先 suppor…
   */
  private effortPatchForModel(
    config: AppConfig,
    newModel: string,
  ): { key: string; value: string | undefined } | null {
    return effortResetPatch(
      'agents.codex.reasoningEffort',
      config.agents?.codex?.reasoningEffort as string | undefined,
      getReasoningEffortOptions(newModel),
      getDefaultReasoningEffort(newModel),
    );
  }
}
