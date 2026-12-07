import type { ReactNode } from "react";
import { TelepathicRecoveryPolicy } from "../../components/TelepathicRecoveryPolicy";
import type { TelepathicTopic } from "../../telepathicExchange/types";

const topics: Record<TelepathicTopic, [string, string]> = {
  location: ["Lokalizacja", "Location"],
  structure_or_object: ["Struktura / obiekt", "Structure / object"],
  human_or_machine_activity: ["Aktywność człowieka / maszyny", "Human / machine activity"],
  event: ["Zdarzenie", "Event"],
  person: ["Człowiek", "Person"],
  any: ["Dowolny", "Any"],
};
export function topicLabel(topic: TelepathicTopic, pl: boolean) {
  return topics[topic][pl ? 0 : 1];
}

export function TelepathicWorkspace({ children, heading, history, sidebar }: {
  children: ReactNode;
  heading: ReactNode;
  history: ReactNode;
  sidebar?: ReactNode;
}) {
  return <div className="telepathic-workspace">
    {heading}
    <div className="telepathic-workspace-layout">
      <div className="telepathic-exchange-stack">{children}</div>
      <aside className="telepathic-workspace-side">{history}{sidebar}</aside>
    </div>
  </div>;
}

export function TelepathicHeading({ pl, aiOnly, status, complete, detail, actions }: {
  pl: boolean;
  aiOnly?: boolean;
  status?: string;
  complete?: boolean;
  detail?: string;
  actions?: ReactNode;
}) {
  return <section className="panel telepathic-hero">
    <div>
      <h2>{complete ? (pl ? "Podsumowanie wymiany" : "Exchange summary")
        : status ? (aiOnly ? (pl ? "Wymiana AI ↔ AI" : "AI ↔ AI exchange") : (pl ? "Wymiana telepatyczna" : "Telepathic exchange"))
        : (pl ? "Nowa wymiana" : "New exchange")}</h2>
      <p>{aiOnly ? "AI ↔ AI" : (pl ? "Człowiek + AI" : "Human + AI")}{detail && ` · ${detail}`}</p>
    </div>
    <div className="telepathic-action-row">
      {status && <span className="telepathic-status-chip" role="status">{status}</span>}
      {actions}
    </div>
  </section>;
}

export function TelepathicRules({ pl, disabled, roundCount, maxRounds, topic, discloseTopic, automatic, onRounds, onTopic,
  onDisclose, onRecovery, children }: {
  pl: boolean;
  disabled: boolean;
  roundCount: number;
  maxRounds: number;
  topic: TelepathicTopic;
  discloseTopic: boolean;
  automatic: boolean;
  onRounds(value: number): void;
  onTopic(value: TelepathicTopic): void;
  onDisclose(value: boolean): void;
  onRecovery(value: boolean): void;
  children: ReactNode;
}) {
  return <section className="panel telepathic-exchange-panel" data-setup-step={3}>
    <h3>{pl ? "Krok 3 — Zasady wymiany" : "Step 3 — Exchange rules"}</h3>
    <fieldset className="telepathic-setup-fields" disabled={disabled}>
      <div className="telepathic-config-grid">
        <label><span>{pl ? "Liczba rund" : "Rounds"}</span><input type="number" min={1} max={maxRounds} value={roundCount}
          onChange={event => onRounds(Math.max(1, Math.min(maxRounds, Math.floor(Number(event.target.value) || 1))))} /></label>
        <label><span>{pl ? "Temat" : "Topic"}</span><select value={topic}
          onChange={event => onTopic(event.target.value as TelepathicTopic)}>
          {(Object.keys(topics) as TelepathicTopic[]).map(item => <option value={item} key={item}>{topicLabel(item, pl)}</option>)}
        </select></label>
      </div>
      <label className="telepathic-check"><input type="checkbox" checked={discloseTopic} onChange={event => onDisclose(event.target.checked)} />
        <span>{pl ? "Pokaż temat odbiorcom" : "Disclose topic to receivers"}</span>
      </label>
      <details>
        <summary>{pl ? "Ustawienia odzyskiwania" : "Recovery settings"}</summary>
        <TelepathicRecoveryPolicy pl={pl} automatic={automatic} disabled={disabled} onChange={onRecovery} />
      </details>
    </fieldset>
    {children}
  </section>;
}

export function TelepathicPlan({ pl, schedule, workspaceName }: {
  pl: boolean;
  schedule: Array<{ roundId: string; roundNumber: number; sender: string }>;
  workspaceName?: string;
}) {
  return <section className="panel telepathic-exchange-panel">
    <h3>{pl ? "Podgląd planu" : "Plan preview"}</h3>
    {schedule.length > 0
      ? <>
        {workspaceName && <small>{pl ? "Workspace zapisu" : "Storage workspace"} · {workspaceName}</small>}
        <div className="telepathic-schedule">{schedule.map(round => <span key={round.roundId}>
          {pl ? "Runda" : "Round"} {round.roundNumber} → {round.sender}
        </span>)}</div>
      </>
      : <small>{pl ? "Zatwierdź uczestników i prowadzącego, aby zobaczyć plan." : "Confirm participants and the lead to see the plan."}</small>}
  </section>;
}


export function TelepathicSeriesSummary({ pl, workspaceName, completedRounds, totalRounds, participantCount, children }: {
  pl: boolean;
  workspaceName: string;
  completedRounds: number;
  totalRounds: number;
  participantCount: number;
  children?: ReactNode;
}) {
  return <section className="panel telepathic-exchange-panel">
    <h3>{pl ? "Stan serii" : "Series status"}</h3>
    <small>{pl ? "Workspace zapisu" : "Storage workspace"} · {workspaceName}</small>
    <dl className="telepathic-summary-stats">
      <div><dt>{pl ? "Ukończone rundy" : "Completed rounds"}</dt><dd>{completedRounds}/{totalRounds}</dd></div>
      <div><dt>{pl ? "Uczestnicy" : "Participants"}</dt><dd>{participantCount}</dd></div>
    </dl>
    {children}
  </section>;
}
