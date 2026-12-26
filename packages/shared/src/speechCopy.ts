import { CLOUD_SPEECH_PROVIDER_NAMES, type CloudSpeechProvider } from "@t3tools/contracts/speech";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/** @public */
export function cloudSpeechDisclosure(
  provider: CloudSpeechProvider,
  environment: string,
  resolve: M = mSource,
  openaiBaseUrl?: string,
) {
  return provider === "openrouter"
    ? resolve(
        msg`After you stop, ${{ environment }} sends the recording to OpenRouter. OpenRouter chooses who runs your model. T3 requests zero data retention; your OpenRouter account may allow safety retention.`,
      )
    : resolve(
        msg`After you stop, ${{ environment }} sends your recording and vocabulary hints, including project names, to ${{ provider: (provider === "openai" && openaiBaseUrl) || CLOUD_SPEECH_PROVIDER_NAMES[provider] }}.`,
      );
}
