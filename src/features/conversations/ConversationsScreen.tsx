import { BrainCircuit, Check, MessageCircle, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import { ModuleHelpButton, ModuleHelpPanel } from "../../components/ModuleHelp";
import { PageHeader } from "../../components/PageHeader";
import { ProfileSelector } from "../../components/ProfileSelector";
import { aiIsBeDisplayName } from "../../domain/isBeIdentity";
import type { getCopy } from "../../i18n";
import type { AppRepository } from "../../storage/repository";
import type { AppSettings, Profile, Workspace } from "../../types";
import { ChatPanel } from "./ChatPanel";
import { TelepathicExchangePanel } from "./TelepathicExchangePanel";
import { TelepathicTrainingPanel } from "./TelepathicTrainingPanel";

export interface ConversationsScreenProps {
  copy: ReturnType<typeof getCopy>;
  settings: AppSettings;
  profile: Profile | null;
  workspace: Workspace;
  repository: AppRepository | null;
  profiles: Profile[];
  workspaces: Workspace[];
  onProfileChange: (profileId: string) => void;
  createdNotice: { workspaceId: string; workspaceName: string; profileName: string } | null;
  onDismissCreatedNotice: () => void;
  onOperationBusyChange?: (busy: boolean) => void;
}

export function ConversationsScreen({
  copy,
  settings,
  profile,
  workspace,
  repository,
  profiles,
  workspaces,
  onProfileChange,
  createdNotice,
  onDismissCreatedNotice,
  onOperationBusyChange,
}: ConversationsScreenProps) {
  const [helpOpen, setHelpOpen] = useState(false);
  const [surface, setSurface] = useState<"conversation" | "telepathic">("conversation");
  const [exchangeKind, setExchangeKind] = useState<"human-ai" | "ai-ai">("human-ai");
  const [operationBusy, setOperationBusy] = useState(false);
  const operationBusyRef = useRef(false);
  const handleBusyChange = useCallback((busy: boolean) => { operationBusyRef.current = busy; setOperationBusy(busy); onOperationBusyChange?.(busy); }, [onOperationBusyChange]);

  const pl = settings.interfaceLanguage === "pl";

  return (
    <>
      <div className="page workspace-page conversations-page">
        <PageHeader
          title={copy.conversationsNav}
          subtitle={surface === "telepathic" && exchangeKind === "ai-ai"
            ? (pl ? "Wymiana między profilami AI" : "Exchange between AI Profiles")
            : `${workspace.name} · ${profile ? aiIsBeDisplayName(profile) : "—"}`}
          action={<div className="module-header-actions"><ProfileSelector profiles={profiles} value={workspace.profileId} onChange={onProfileChange} language={settings.interfaceLanguage} disabled={operationBusy} />{surface === "conversation" && <ModuleHelpButton
            label={pl ? "Jak działa rozmowa?" : "How does Conversation work?"} icon={MessageCircle}
            expanded={helpOpen} controlsId="conversation-help-panel" onToggle={() => setHelpOpen(current => !current)} />}</div>}
        />
        {helpOpen && surface === "conversation" && <ConversationHelpPanel language={settings.interfaceLanguage} />}
        <div className="conversation-surface-switch" role="tablist" aria-label={settings.interfaceLanguage === "pl" ? "Tryb rozmowy" : "Conversation mode"}><button role="tab" aria-selected={surface === "conversation"} className={surface === "conversation" ? "active" : ""} disabled={operationBusy} onClick={() => { if (!operationBusyRef.current) setSurface("conversation"); }}>{settings.interfaceLanguage === "pl" ? "Zwykła rozmowa" : "Normal conversation"}</button><button role="tab" aria-selected={surface === "telepathic"} className={surface === "telepathic" ? "active" : ""} disabled={operationBusy} onClick={() => { if (!operationBusyRef.current) setSurface("telepathic"); }}>{settings.interfaceLanguage === "pl" ? "Wymiana telepatyczna" : "Telepathic exchange"}</button></div>
        {createdNotice && <div className="workspace-created-notice"><Check size={16} /><span><strong>{copy.workspaceCreated}</strong><small>{createdNotice.profileName} → {createdNotice.workspaceName}</small></span><button className="icon-button" onClick={onDismissCreatedNotice}><X size={14} /></button></div>}
        {surface === "conversation"
          ? <ChatPanel copy={copy} settings={settings} profile={profile} workspace={workspace} repository={repository} fixedMode="conversation" onBusyChange={handleBusyChange} />
          : <div className="telepathic-conversation">
            <div className="telepathic-kind-switch" role="group"
              aria-label={pl ? "Uczestnicy wymiany" : "Exchange participants"}>
              <button type="button" aria-pressed={exchangeKind === "human-ai"}
                className={exchangeKind === "human-ai" ? "active" : ""} disabled={operationBusy}
                onClick={() => { if (!operationBusyRef.current) setExchangeKind("human-ai"); }}>
                <strong>{pl ? "Człowiek + AI" : "Human + AI"}</strong>
                <small>{pl ? "Weź udział jako prowadzący lub odbiorca" : "Join as the lead or a receiver"}</small>
              </button>
              <button type="button" aria-pressed={exchangeKind === "ai-ai"}
                className={exchangeKind === "ai-ai" ? "active" : ""} disabled={operationBusy}
                onClick={() => { if (!operationBusyRef.current) setExchangeKind("ai-ai"); }}>
                <strong>AI ↔ AI</strong>
                <small>{pl ? "Obserwuj wymianę 2–6 modeli" : "Observe an exchange between 2–6 models"}</small>
              </button>
            </div>
            <details className="panel telepathic-help">
              <summary>{pl ? "Jak działa wymiana telepatyczna?" : "How does telepathic exchange work?"}</summary>
              <TelepathicExchangeHelpPanel language={settings.interfaceLanguage} aiOnly={exchangeKind === "ai-ai"} />
            </details>
            {exchangeKind === "human-ai"
              ? <TelepathicExchangePanel key={workspace.id} copy={copy} settings={settings} profile={profile}
                workspace={workspace} repository={repository} profiles={profiles} workspaces={workspaces} onBusyChange={handleBusyChange} />
              : <TelepathicTrainingPanel copy={copy} settings={settings}
                repository={repository} profiles={profiles} workspaces={workspaces} onBusyChange={handleBusyChange} />}
          </div>}
      </div>
    </>
  );
}


function ConversationHelpPanel({ language }: { language: AppSettings["interfaceLanguage"] }) {
  const pl = language === "pl";
  return <ModuleHelpPanel id="conversation-help-panel" title={pl ? "Jak działa rozmowa?" : "How does Conversation work?"} icon={MessageCircle}>
    {pl ? <>
      <p>Rozmowa pozwala prowadzić zwykły dialog z wybraną tożsamością Viewera należącą do aktywnego Profilu i Conversation Workspace. Wpisz wiadomość w polu na dole i wybierz <strong>Wyślij</strong>. Rozmowa oraz jej historia są zapisywane lokalnie; możesz utworzyć kolejną rozmowę, zmienić jej nazwę, wyeksportować ją albo zarchiwizować.</p>
      <p>Przycisk spinacza pozwala dodać dokumenty i obrazy. Dokumenty są zapisywane jako <strong>Źródła Workspace</strong> i możesz zdecydować, które z nich są aktywne. Obrazy są przekazywane w następnej turze tylko wtedy, gdy wybrana trasa modelu obsługuje vision; aplikacja odrzuci obraz zamiast wysyłać go do niezgodnego modelu.</p>
      <p>Dla wytrenowanej tożsamości z dostępnym pakietem opcja <strong>Użyj Viewer Learning</strong> jest domyślnie włączona. Do rozmowy dołączane są dokładnie jej aktywne <strong>Field Guide</strong> i <strong>Viewer Notes</strong> jako kontekst tylko do odczytu. Możesz wyłączyć tę opcję dla danej rozmowy. Conversation nie tworzy, nie aktualizuje ani nie aktywuje nowych wersji Field Guide lub Viewer Notes.</p>
      <p>Wskaźnik <strong>Szacowany kontekst</strong> pokazuje przybliżone wykorzystanie okna kontekstowego. Gdy aktywne źródła i historia zbliżają się do limitu modelu, usuń niepotrzebne źródła albo rozpocznij nową rozmowę.</p>
    </> : <>
      <p>Conversation lets you hold an ordinary dialogue with a selected Viewer identity that belongs to the active Profile and Conversation Workspace. Enter a message in the composer at the bottom and choose <strong>Send</strong>. The conversation and its history are stored locally; you can create another conversation, rename it, export it, or archive it.</p>
      <p>Use the paperclip button to attach documents and images. Documents are stored as <strong>Workspace Sources</strong>, and you can choose which sources are active. Images are sent with the next turn only when the selected model route supports vision; the app rejects the image instead of sending it to an incompatible model.</p>
      <p>For a trained identity with an available package, <strong>Use Viewer Learning</strong> is enabled by default. That identity’s exact active <strong>Field Guide</strong> and <strong>Viewer Notes</strong> are attached as read-only context. You may disable the option for an individual conversation. Conversation never creates, updates, or activates Field Guide or Viewer Notes versions.</p>
      <p>The <strong>Estimated context</strong> indicator shows the approximate use of the context window. If active sources and conversation history approach the model limit, remove unnecessary sources or start a new conversation.</p>
    </>}
  </ModuleHelpPanel>;
}


function TelepathicExchangeHelpPanel({ language, aiOnly }: { language: AppSettings["interfaceLanguage"]; aiOnly: boolean }) {
  const pl = language === "pl";
  if (aiOnly) return <ModuleHelpPanel id="conversation-help-panel" title={pl ? "Wymiana AI ↔ AI" : "AI ↔ AI exchange"} icon={BrainCircuit}>
    <p>{pl ? "Wybierz 2–6 różnych Profili AI i jednego stałego prowadzącego. W każdej rundzie prowadzący przygotowuje i zamraża cel. Pozostałe modele opisują wrażenia przed Reveal. Prowadzący może zadać pytania w maksymalnie trzech dodatkowych cyklach."
      : "Choose 2–6 distinct AI Profiles and one fixed lead. In each round the lead prepares and locks the target. The remaining models record impressions before Reveal. The lead can ask questions in up to three additional cycles."}</p>
    <p>{pl ? "Operator obserwuje przebieg. Modele otrzymują materiały właściwe dla ich roli i udostępniają wypowiedzi po uzyskaniu zgody. Używają zamrożonych wersji Field Guide i Viewer Notes tylko do odczytu. W tej historii znajdziesz też zapisane serie AI ↔ AI z Training."
      : "The operator observes the run. Models receive material appropriate to their roles and share responses with consent. They read frozen Field Guide and Viewer Notes versions. This history also includes AI ↔ AI series previously saved in Training."}</p>
  </ModuleHelpPanel>;
  return <ModuleHelpPanel id="conversation-help-panel" title={pl ? "Jak działa wymiana telepatyczna?" : "How does telepathic exchange work?"} icon={BrainCircuit}>
    <p>{pl ? "Wybierz uczestników i zdecyduj, kto przygotowuje cel: Ty albo jeden wybrany Profil AI, stały przez całą serię. Twórca celu otrzymuje losowy obszar, ukryty przed odbiorcami. Nadawca zapisuje i zamraża cel przed rozpoczęciem opisu. Odbiorcy nie widzą go; najpierw zapisują wrażenia, a prowadzący może następnie poprowadzić do trzech dodatkowych cykli pytań. Nie muszą zgadywać, czym jest cel." : "Choose the participants and decide who prepares the target: you or one selected AI Profile, fixed throughout the series. The target creator receives a random area hidden from receivers. The sender saves and locks the target before any descriptions begin. Receivers cannot see it; they first record impressions, then the lead may conduct up to three additional question cycles. They do not have to guess what the target is."}</p>
    <p>{pl ? "Kiedy wszystkie opisy zostaną zamknięte, aplikacja ujawnia zamrożony cel i pokazuje odpowiedzi. AI piszą refleksje automatycznie; własna refleksja człowieka pozostaje jego decyzją. AI może następnie wybrać, czy chce poznać odpowiedzi innych. Każda nowa runda jest oddzielna, a dopiero po całej serii AI automatycznie przegląda zapis wszystkich swoich rund. Zatrzymaj przerywa dalsze wysyłanie. Metryki pokazują rzeczywiste wywołania, tokeny, czas i dostępny koszt." : "After all descriptions are closed, the app reveals the locked target and shows the answers. AI reflections run automatically; the human writes their own reflection. An AI may then choose whether to see the other answers. Each new round is separate; only after the whole series may an AI automatically review all its own rounds. Stop interrupts further dispatch. Metrics show actual calls, tokens, time and available cost."}</p>
    <p>{pl ? "Gdy Reveal zawiera obraz, dodaj krótki opis tekstowy, ponieważ nie wszystkie modele odczytują obrazy." : "If Reveal includes an image, add a short text description because not every model can read images."}</p>
  </ModuleHelpPanel>;
}
