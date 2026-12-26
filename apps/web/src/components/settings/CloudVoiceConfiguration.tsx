import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { cloudSpeechDisclosure } from "@t3tools/shared/speechCopy";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { hasFeatureFlag } from "@t3tools/client-runtime/state/server";
import {
  configuredSecretSources,
  secretRequestReference,
} from "@t3tools/client-runtime/secret-request";
import {
  getCloudSpeechKeys,
  getCloudSpeechModels,
  setCloudSpeechKey,
} from "@t3tools/client-runtime/voice-input";
import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import type { SecretProviderId } from "@t3tools/contracts/secretReference";
import type { VoiceTranscriptionDestination } from "@t3tools/contracts/settings";
import {
  isSecretReference,
  type SettingsSecretValue,
} from "@t3tools/contracts/settingsSecretValue";
import {
  CloudSpeechApiKey,
  DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL,
  CLOUD_SPEECH_LABELS,
  CLOUD_SPEECH_PROVIDER_NAMES,
  DEFAULT_OPENAI_SPEECH_BASE_URL,
  normalizeOpenAiSpeechBaseUrl,
  type CloudSpeechModel,
  type CloudSpeechProvider,
} from "@t3tools/contracts/speech";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as HttpClient from "effect/http/HttpClient";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useId, useState } from "react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  inEnvironmentSpeechRuntime,
  runEnvironmentSpeech,
} from "../../speech/runEnvironmentSpeech";
import {
  chooseAudioDestination,
  pendingCloudAudioChoice,
  useAudioChoice,
} from "../../speech/voiceConsent";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { CatalogCombobox } from "./CatalogCombobox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { OpenRouterSignIn } from "./OpenRouterSignIn";
import { SecretInput } from "./SecretInput";
import { SecretSourceSelect } from "./SecretSourceInput";

// Per dialog instance, not an Atom.family: key presence must be read fresh each time it opens.
export function useCloudRead<A, E>(
  prepared: PreparedConnection | null,
  read: (prepared: PreparedConnection) => Effect.Effect<A, E, HttpClient.HttpClient>,
) {
  const make = (connection: PreparedConnection | null) => ({
    prepared: connection,
    atom: Atom.make(
      connection ? inEnvironmentSpeechRuntime(read(connection)) : Effect.succeed(null),
    ),
  });
  const [current, setCurrent] = useState(() => make(prepared));
  if (current.prepared !== prepared) setCurrent(make(prepared));
  return [useAtomValue(current.atom), useAtomRefresh(current.atom)] as const;
}
const isApiKey = Schema.is(CloudSpeechApiKey);
type CloudDestination = Extract<VoiceTranscriptionDestination, { kind: "cloud" }>;

/** Chooses the OpenRouter model dictation transcribes with. */
function ModelPicker({
  models,
  value,
  onChange,
  disabled,
  current,
}: {
  models: ReadonlyArray<CloudSpeechModel>;
  value: string;
  onChange: (next: string) => void;
  disabled: boolean;
  /** The grant's model, flagged when the catalog no longer lists it. */
  current: string | undefined;
}) {
  const gt = useGT();
  const selected = models.find((model) => model.id === value) ?? null;
  const delisted = current !== undefined && !models.some((model) => model.id === current);
  return (
    <div className="grid gap-1">
      <CatalogCombobox
        items={models}
        value={value}
        onChange={onChange}
        disabled={disabled}
        id="voice-cloud-model"
        label={gt`OpenRouter model`}
        placeholder={gt`Search transcription models`}
        empty={<T>No transcription model matches.</T>}
      />
      {delisted ? (
        <p className="text-sm text-destructive" role="alert">
          <T>
            OpenRouter no longer lists <Var>{current}</Var>. Dictation stays off until you choose
            another model.
          </T>
        </p>
      ) : selected ? (
        <p className="truncate text-xs text-muted-foreground">{selected.id}</p>
      ) : null}
    </div>
  );
}

/** The OpenRouter model dictation uses, chosen once OpenRouter is set up on the environment. */
export function OpenRouterDictationModel({
  environmentId,
  model,
}: {
  environmentId: EnvironmentPresentation["environmentId"];
  model: string;
}) {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const canUse = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [models, reload] = useCloudRead(canUse ? prepared : null, getCloudSpeechModels);
  const listed = AsyncResult.isSuccess(models) ? (models.value?.models ?? null) : null;
  if (listed)
    return (
      <ModelPicker
        models={listed}
        value={model}
        current={model}
        disabled={false}
        onChange={(next) => {
          if (next && next !== model)
            chooseAudioDestination({
              kind: "cloud",
              provider: "openrouter",
              environmentId,
              model: next,
            });
        }}
      />
    );
  return AsyncResult.isFailure(models) ? (
    <Button size="sm" variant="outline" type="button" onClick={reload}>
      <T>Retry loading models</T>
    </Button>
  ) : (
    <p role="status" className="text-sm text-muted-foreground">
      <T>Loading transcription models…</T>
    </p>
  );
}

export function CloudVoiceConfiguration({
  environment,
  provider,
  active,
  close,
}: {
  environment: Pick<EnvironmentPresentation, "environmentId" | "label" | "serverConfig">;
  provider: CloudSpeechProvider;
  active: boolean;
  close: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const id = environment.environmentId;
  const name = CLOUD_SPEECH_LABELS[provider];
  const company = CLOUD_SPEECH_PROVIDER_NAMES[provider];
  const routed = provider === "openrouter";
  const formId = useId();
  const prepared = Option.getOrNull(usePreparedConnection(id));
  const canUse = useEnvironmentScope(id, AuthOrchestrationOperateScope);
  const canManage = useEnvironmentScope(id, AuthSettingsWriteScope);
  const canUseReferences = useEnvironmentScope(id, AuthProvidersManageScope);
  const [presence, refresh] = useCloudRead(canUse ? prepared : null, getCloudSpeechKeys);
  const choice = useAudioChoice();
  const grant = choice === "off" ? null : choice;
  const currentModel =
    active && grant?.destination.kind === "cloud" && grant.destination.provider === "openrouter"
      ? grant.destination.model
      : undefined;
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const keys = AsyncResult.isSuccess(presence) ? presence.value : null;
  const saved = keys?.[provider];
  const savedBaseUrl = provider === "openai" ? keys?.openaiBaseUrl : undefined;
  const [baseUrlDraft, setBaseUrlDraft] = useState<string | null>(null);
  const baseUrl = normalizeOpenAiSpeechBaseUrl(baseUrlDraft ?? savedBaseUrl ?? "");
  const baseUrlChanged = savedBaseUrl !== undefined && baseUrl !== savedBaseUrl;
  const approvedBaseUrl =
    grant?.destination.kind === "cloud" && grant.destination.provider === "openai"
      ? (grant.destination.baseUrl ?? "")
      : "";
  const endpointChanged = provider === "openai" && baseUrl !== approvedBaseUrl;
  const existing = environment.serverConfig?.settings?.cloudSpeechCredentials?.[provider];
  const sources =
    canUseReferences &&
    hasFeatureFlag(environment.serverConfig, "secretProviders") &&
    environment.serverConfig?.secretReferences
      ? configuredSecretSources(environment.serverConfig.settings?.secretProviders ?? {}, messages)
      : [];
  const reference =
    isSecretReference(existing) && sources.some((s) => s.id === existing.provider)
      ? existing
      : null;
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(reference?.provider ?? null);
  const [draft, setDraft] = useState(reference?.reference ?? "");
  const source = sources.find((s) => s.id === sourceId);
  const credential =
    sourceId !== null
      ? source && secretRequestReference(source, draft)
      : isApiKey(draft.trim())
        ? draft.trim()
        : undefined;
  const keyChanged =
    credential !== undefined &&
    !(
      isSecretReference(credential) &&
      reference?.provider === credential.provider &&
      reference.reference === credential.reference
    );
  const connected = canUse && prepared !== null;
  const editingBaseUrl = canManage && savedBaseUrl !== undefined;
  const editingKey =
    canManage && saved !== undefined && (routed || active || !saved || editingBaseUrl);
  const keyReady = draft.trim() ? credential !== undefined : Boolean(saved);
  // The model is chosen in voice settings once OpenRouter is set up; it starts at the default.
  const destination = (): CloudDestination =>
    routed
      ? {
          kind: "cloud",
          provider: "openrouter",
          environmentId: id,
          model: currentModel ?? DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL,
        }
      : provider === "openai"
        ? { kind: "cloud", provider, environmentId: id, ...(baseUrl && { baseUrl }) }
        : { kind: "cloud", provider, environmentId: id };
  const enable = () => chooseAudioDestination(destination());
  const grantChanges = !active || endpointChanged;
  const canSubmit = routed
    ? keyReady && (grantChanges || keyChanged)
    : provider === "openai" && savedBaseUrl !== undefined
      ? keyReady && baseUrl !== undefined && (grantChanges || keyChanged || baseUrlChanged)
      : credential !== undefined;

  const saveSettings = async (
    value: SettingsSecretValue | null | undefined,
    thenEnable: boolean,
    nextBaseUrl?: string,
  ) => {
    if (!connected || !canManage || busy) return;
    setError("");
    setBusy(true);
    try {
      const commit = thenEnable ? pendingCloudAudioChoice(destination()) : null;
      await runEnvironmentSpeech(setCloudSpeechKey(prepared, provider, value, nextBaseUrl));
      refresh();
      commit?.();
      close();
    } catch {
      setError(gt`Couldn’t save this change. Check your connection and try again.`);
    }
    setBusy(false);
  };
  const submit = () => {
    if (!canSubmit || busy) return;
    const nextKey = keyChanged || (!routed && !editingBaseUrl) ? credential : undefined;
    if (nextKey !== undefined || baseUrlChanged)
      return void saveSettings(nextKey, grantChanges, baseUrlChanged ? baseUrl : undefined);
    if (grantChanges) enable();
    close();
  };

  const keyField = (
    <>
      {/* OpenRouter's sign-in divider names the key field instead. */}
      {!routed && (
        <Label htmlFor="voice-cloud-key">
          {(routed || editingBaseUrl) && saved ? gt`Replace API key` : gt`API key`}
        </Label>
      )}
      <div className="flex min-w-0 items-start gap-2">
        {sources.length > 0 && (
          <SecretSourceSelect
            value={sourceId}
            sources={sources}
            label={gt`${{ company }} API key`}
            disabled={busy}
            onValueChange={(next) => {
              setSourceId(next);
              setDraft("");
              setError("");
            }}
          />
        )}
        <div className="min-w-0 flex-1">
          {sourceId !== null ? (
            <Input
              key={sourceId}
              id="voice-cloud-key"
              name="reference"
              aria-label={gt`${{ company }} API key reference`}
              autoFocus={!routed}
              placeholder={source?.referencePlaceholder}
              value={draft}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
            />
          ) : (
            <SecretInput
              id="voice-cloud-key"
              name="key"
              aria-label={gt`${{ company }} API key`}
              autoFocus={!routed}
              placeholder={gt`Enter API key`}
              value={draft}
              configured={saved === true}
              disabled={busy}
              maxLength={4096}
              onChange={(event) => setDraft(event.target.value)}
            />
          )}
        </div>
      </div>
      {draft.trim() && !credential ? (
        <p className="text-sm text-muted-foreground">
          {source?.invalidReferenceMessage ?? gt`Enter an API key, not a URL or secret reference.`}
        </p>
      ) : active && !routed && !editingBaseUrl ? (
        <p className="text-sm text-muted-foreground">
          {gt`Updating the key keeps dictation enabled.`}
        </p>
      ) : (routed || editingBaseUrl) && saved ? (
        <p className="text-sm text-muted-foreground">{gt`Leave blank to keep the saved key.`}</p>
      ) : null}
    </>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {remove
              ? gt`Remove the ${{ company }} key?`
              : active
                ? provider === "openai"
                  ? gt`Manage OpenAI dictation`
                  : gt`Manage ${{ company }} key`
                : gt`Use ${{ name }} for dictation?`}
          </DialogTitle>
          <DialogDescription>
            {remove
              ? gt`Everyone using ${{ name }} for dictation on ${{ environment: environment.label }} will lose access.`
              : active && !routed && provider !== "openai"
                ? gt`Anyone with dictation access to ${{ environment: environment.label }} can use this API key.`
                : cloudSpeechDisclosure(provider, environment.label, messages, baseUrl)}
          </DialogDescription>
        </DialogHeader>
        {!remove && (
          <DialogPanel>
            {!connected ? (
              <p>
                <T>
                  Connect to <Var>{environment.label}</Var> with dictation access to continue.
                </T>
              </p>
            ) : AsyncResult.isFailure(presence) && saved === undefined ? (
              <Button size="sm" variant="outline" onClick={refresh}>
                <T>Retry loading API key</T>
              </Button>
            ) : routed &&
              AsyncResult.isSuccess(presence) &&
              presence.value &&
              saved === undefined ? (
              <p>
                <T>
                  Update <Var>{environment.label}</Var> to use OpenRouter dictation.
                </T>
              </p>
            ) : saved === undefined ? (
              <p role="status">
                <T>Checking for an API key…</T>
              </p>
            ) : routed ? (
              <div className="grid gap-2">
                {/* Sign-in has its own code form, which must not nest in the key form. */}
                {editingKey && (
                  <OpenRouterSignIn
                    prepared={prepared}
                    disabled={busy}
                    onSignedIn={() => {
                      refresh();
                      if (!active) enable();
                      close();
                    }}
                  />
                )}
                <form
                  id={formId}
                  className="grid gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submit();
                  }}
                >
                  {editingKey ? (
                    keyField
                  ) : !saved ? (
                    <p>
                      <T>
                        Ask an administrator on <Var>{environment.label}</Var> to add an API key.
                      </T>
                    </p>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      <T>
                        Uses the API key saved on <Var>{environment.label}</Var>. This choice
                        applies only to this device.
                      </T>
                    </p>
                  )}
                </form>
              </div>
            ) : editingKey ? (
              <form
                id={formId}
                className="grid gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  submit();
                }}
              >
                {editingBaseUrl && (
                  <div className="grid gap-2">
                    <Label htmlFor={`${formId}-base-url`}>{gt`Base URL`}</Label>
                    <Input
                      id={`${formId}-base-url`}
                      inputMode="url"
                      placeholder={DEFAULT_OPENAI_SPEECH_BASE_URL}
                      value={baseUrlDraft ?? savedBaseUrl}
                      onChange={(event) => setBaseUrlDraft(event.target.value)}
                      disabled={busy}
                      aria-invalid={baseUrl === undefined}
                      aria-describedby={`${formId}-base-url-hint`}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <p id={`${formId}-base-url-hint`} className="text-sm text-muted-foreground">
                      {baseUrl === undefined
                        ? gt`Enter an HTTPS API base URL without credentials, a query, or a fragment. Localhost may use HTTP.`
                        : gt`Leave blank for OpenAI. A custom endpoint receives recordings and the saved API key from this environment.`}
                    </p>
                  </div>
                )}
                {keyField}
              </form>
            ) : !saved ? (
              <p>
                <T>
                  Ask an administrator on <Var>{environment.label}</Var> to add an API key.
                </T>
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                <T>This choice applies only to this device. Choose Off to stop sharing.</T>
              </p>
            )}
          </DialogPanel>
        )}
        {error && (
          <p className="px-6 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          {connected && canManage && saved && (active || routed) && !remove && (
            <div className="sm:mr-auto">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setRemove(true)}
              >
                <T>Remove key…</T>
              </Button>
            </div>
          )}
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={close}>
            <T>Cancel</T>
          </Button>
          {connected &&
            (remove ? (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() => void saveSettings(null, false)}
              >
                <T>Remove key</T>
              </Button>
            ) : routed ? (
              saved !== undefined && (saved || canManage) ? (
                <Button type="submit" form={formId} size="sm" disabled={busy || !canSubmit}>
                  {active ? gt({ context: "verb" })`Save` : gt`Save and enable`}
                </Button>
              ) : null
            ) : editingKey ? (
              <Button type="submit" form={formId} size="sm" disabled={busy || !canSubmit}>
                {active
                  ? editingBaseUrl
                    ? endpointChanged && !baseUrlChanged && !keyChanged
                      ? gt`Confirm destination`
                      : gt`Save`
                    : gt`Save key`
                  : gt`Save and enable`}
              </Button>
            ) : saved && grantChanges ? (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  enable();
                  close();
                }}
              >
                <T>
                  Use <Var>{name}</Var>
                </T>
              </Button>
            ) : null)}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
