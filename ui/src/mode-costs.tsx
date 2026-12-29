import { clipNano, realtimeAudioRates } from "./costs";
import { DRAFT_MODEL } from "./settings";
import { t } from "./strings";

const usd = (value: number) =>
  value.toLocaleString(undefined, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 3,
  });

export function ModeCosts({ mode }: { mode: "agent" | "cloud" }) {
  return (
    <details className="kv-card-fold">
      <summary>{t("modeCosts")}</summary>
      <dl className="kv-tool-list">
        {mode === "cloud"
          ? ([DRAFT_MODEL, "gpt-transcribe"] as const).map((model) => (
              <div key={model}>
                <dt>{model}</dt>
                <dd>
                  {t(model === DRAFT_MODEL ? "modeCostLiveExample" : "modeCostRecordedExample")}{" "}
                  {t("modeCostMinute", {
                    minute: usd(clipNano(model, 60_000)! / 1e9),
                    ten: usd(clipNano(model, 600_000)! / 1e9),
                  })}
                </dd>
              </div>
            ))
          : (["gpt-realtime-2.1-mini", "gpt-realtime-2.1"] as const).map((model) => {
              const { input, output } = realtimeAudioRates(model);
              return (
                <div key={model}>
                  <dt>{model}</dt>
                  <dd>
                    {t(model === "gpt-realtime-2.1-mini" ? "modeCostMiniExample" : "modeCostFullExample")}{" "}
                    {t("modeCostTokens", {
                      input: usd(input),
                      output: usd(output),
                      example: usd((input + output) / 1000),
                    })}
                  </dd>
                </div>
              );
            })}
      </dl>
      <p className="kv-help">{t(mode === "cloud" ? "modeCostCloudNote" : "modeCostAgentNote")}</p>
      <a
        className="kv-link"
        href="https://developers.openai.com/api/docs/pricing"
        target="_blank"
        rel="noopener noreferrer"
      >
        {t("modeCostLink")}
      </a>
    </details>
  );
}
