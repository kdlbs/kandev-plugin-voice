import { t } from "./strings";
import { useEffect, useState } from "react";
import { host } from "./host";

type Total = { model: string; durationMs: number; nanoUsd: number; unpriced: number; events: number };
const labels: Record<string, string> = {
  browser: t("settingsEngineWebSpeech"),
  "local-whisper": t("settingsEngineWhisperWeb"),
  "custom-server": t("settingsEngineWhisperServer"),
};

export function summarize(rows: Total[]) {
  const models = new Map<string, Total>();
  for (const row of rows) {
    const { model } = row;
    const total = models.get(model) ?? { model, durationMs: 0, nanoUsd: 0, unpriced: 0, events: 0 };
    total.durationMs += row.durationMs;
    total.nanoUsd += row.nanoUsd;
    total.unpriced += row.unpriced;
    total.events += row.events;
    models.set(model, total);
  }
  return [...models.values()];
}

const usd = (nano: number) =>
  (nano / 1e9).toLocaleString(undefined, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 5,
  });

export function CostHistory() {
  const [range, setRange] = useState("month");
  const [rows, setRows] = useState<Total[]>();
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const reload = () => refresh((x) => x + 1);
    window.addEventListener("kandev:cost-estimates", reload);
    return () => window.removeEventListener("kandev:cost-estimates", reload);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const date = new Date();
    if (range === "month") date.setUTCDate(1);
    if (range === "week") date.setUTCDate(date.getUTCDate() - 6);
    setRows(undefined);
    setFailed(false);
    const query = range === "all" ? "" : "?since=" + date.toISOString().slice(0, 10);
    void host()
      .api.fetch("cost-estimates" + query, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const data = summarize(await res.json());
        if (!controller.signal.aborted) setRows(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [range, revision]);

  async function clear() {
    if (!window.confirm(t("usageClearConfirm"))) return;
    try {
      const result = await host().api.fetch("cost-estimates", { method: "DELETE" });
      if (!result.ok) throw new Error();
      window.dispatchEvent(new Event("kandev:cost-estimates"));
    } catch {
      host().toast.error(t("usageClearError"));
    }
  }

  return (
    <div style={{ display: "grid", gap: 12, fontSize: 13, paddingBlock: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <select aria-label={t("usagePeriod")} value={range} onChange={(e) => setRange(e.target.value)}>
          <option value="today">{t("usageToday")}</option>
          <option value="week">{t("usageWeek")}</option>
          <option value="month">{t("usageMonth")}</option>
          <option value="all">{t("usageAll")}</option>
        </select>
        {rows && (
          <strong>
            {t(rows.some((r) => r.unpriced) ? "usagePartial" : "usageEstimate", {
              amount: usd(rows.reduce((n, r) => n + r.nanoUsd, 0)),
            })}
          </strong>
        )}
      </div>
      {failed
        ? t("usageUnavailable")
        : !rows
          ? t("usageLoading")
          : !rows.length
            ? t("usageEmpty")
            : rows.map((row) => (
                <div key={row.model} style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                  <span style={{ flex: 1 }}>{labels[row.model] ?? row.model}</span>
                  <span>
                    {row.durationMs
                      ? t("usageMinutes", { minutes: (row.durationMs / 60000).toFixed(2) })
                      : t(row.events === 1 ? "usageResponse" : "usageResponses", { count: row.events })}
                  </span>
                  <strong>
                    {row.unpriced === row.events
                      ? t("usageUnpriced")
                      : usd(row.nanoUsd) + (row.unpriced ? "+" : "")}
                  </strong>
                </div>
              ))}
      <span>{t("usageNote")}</span>
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        <a href="https://platform.openai.com/usage" target="_blank" rel="noreferrer">
          {t("usageDashboard")}
        </a>
        <button type="button" onClick={clear}>
          {t("usageClear")}
        </button>
      </div>
    </div>
  );
}
