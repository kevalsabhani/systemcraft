// The models a person may choose, with their prices. The server refuses any other.
import type { AiModel } from "@systemcraft/shared";
import { config } from "./config";

export interface Model extends AiModel {
  /** what cached input costs, as a share of the input price */
  cachedShare: number;
}

/** Prices from Anthropic's price list, checked 2026-12-24. The first is the default. */
const CLAUDE: Model[] = [
  { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", inputUsdPerMTok: 2, outputUsdPerMTok: 10, cachedShare: 0.05 },
  { id: "claude-opus-5-6", name: "Claude Opus 5.6", inputUsdPerMTok: 4, outputUsdPerMTok: 20, cachedShare: 0.05 },
];

/** Behind a gateway that knows its model under a name of its own, that one is the only choice. */
export const MODELS: Model[] = config.baseUrl && config.gatewayModel
  ? [{ id: config.gatewayModel, name: config.gatewayModel, inputUsdPerMTok: config.inputUsdPerMTok, outputUsdPerMTok: config.outputUsdPerMTok, cachedShare: 0.1 }]
  : CLAUDE;
