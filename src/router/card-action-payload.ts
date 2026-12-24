/**
 * Card action payload assembly (entry layer).
 *
 * Feishu card callbacks arrive as a normalized `CardActionEvent` whose
 * `action` only carries `value/tag/name/option/formValue` — the
 * `@larksuite/channel` normalizer drops everything else (e.g. `input_value`,
 * multi-select `options`). This module rebuilds the full payload that the
 * router consumes, merging the button's behavior `value` with component
 * out-of-band fields.
 *
 * Extracted from src/index.ts so the entry transform is behavior-testable
 * (see message-handlers.ts / message-handlers.test.ts).
 */

import type { CardActionEvent } from '@larksuite/channel';
import type { CardActionPayload } from './index.js';

/**
 * Build the full card action payload for router.handleCardAction. — The behavior-value field must survive for
 * buttons, so the component field only wins when it is actually present.
 */
export function buildCardActionFullValue(
  actionValue: CardActionPayload,
  action: CardActionEvent,
): CardActionPayload {
  const componentAction = action?.action as
    (Partial<CardActionEvent['action']> & { input_value?: string }) | undefined;
  return {
    ...actionValue,
    option: componentAction?.option ?? actionValue.option,
    formValue: componentAction?.formValue ?? actionValue.formValue,
    inputValue:
      (action?.raw as { action?: { input_value?: string } } | undefined)?.action?.input_value ??
      componentAction?.input_value,
  };
}
