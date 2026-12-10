import { classifyModel } from "@oh-my-pi/pi-catalog/identity";
import { $flag } from "@oh-my-pi/pi-utils";

import type { EditMode } from "../tools/details/edit";
import type { Settings } from "../config/settings";
import { adaptiveEditMode } from "../edit/adaptive";
import { cfgEditAdaptive, cfgEditMode, type EditModeSetting, editModelVariants } from "../edit/settings";
import { matchModelPattern } from "./model-patterns";

/** `edit.modelVariants` entry for `model`: the longest pattern occurring in it (case-insensitive). */
export function editVariantForModel(settings: Settings, model: string | undefined): EditMode | undefined {
	return matchModelPattern(editModelVariants.get(settings), model);
}

export interface EditModeSessionLike {
	settings: Settings;
	getActiveModelString?: () => string | undefined;
}

/** Model families whose edits are known to land better in `replace` than in the default `hashline`. */
export function prefersReplace(model: string): boolean {
	const identity = classifyModel("", model, { lenient: true });
	return (
		identity.class === "kimi" ||
		identity.class === "mimo" ||
		identity.class === "minimax" ||
		identity.class === "deepseek" ||
		identity.class === "stepfun" ||
		identity.family === "codex-spark" ||
		(identity.class === "glm" && identity.family === "flash" && identity.revision === "5.3.0") ||
		(identity.class === "qwen" && identity.revision === "3.8.0")
	);
}

/**
 * Edit tool variant for the active model, or `"none"` when `edit.mode` removes the tool.
 * `"none"` wins over `edit.modelVariants`: tool registration follows the setting, not the model.
 *
 * Only settings-derived `hashline` adapts to the model: the family table above gives the starting point, and
 * with `edit.adaptive` on, this machine's recorded failure rates for the model can overrule it
 * (`edit/adaptive.ts`). Every explicit choice (`edit.modelVariants`, `PI_EDIT_VARIANT`, a non-hashline
 * `edit.mode`, `PI_STRICT_EDIT_MODE`) is honored as written.
 */
export function resolveEditMode(session: EditModeSessionLike): EditModeSetting {
	const mode = cfgEditMode.get(session.settings);
	if (mode === "none") return mode;

	const activeModel = session.getActiveModelString?.();
	const modelVariant = editVariantForModel(session.settings, activeModel);
	if (modelVariant) return modelVariant;
	// `PI_EDIT_VARIANT` pins the mode exactly; only settings-derived hashline adapts to the model.
	if (cfgEditMode.provenance(session.settings) === "env") return mode;
	if (mode === "hashline" && !$flag("PI_STRICT_EDIT_MODE") && activeModel) {
		const start: EditMode = prefersReplace(activeModel) ? "replace" : mode;
		return cfgEditAdaptive.get(session.settings) ? adaptiveEditMode(activeModel, start) : start;
	}
	return mode;
}

/**
 * The grammar `edit` calls take under `session`, as an `EditTool` without a pinned mode reads
 * them: `magic` applies its model-written batch through `replace`, and `none` keeps a valid
 * schema until the next built-in reconcile unregisters the tool.
 */
export function resolveEditToolMode(session: EditModeSessionLike): EditMode {
	const mode = resolveEditMode(session);
	return mode === "none" || mode === "magic" ? "replace" : mode;
}
