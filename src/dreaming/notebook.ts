import { estimateViewerNoteTokens as measure } from "../aiCenter/memoryValidation";
import type { ProviderMessage } from "../providers/types";
import { decodeDreamingJson } from "./responseJson";

export interface Notebook {
  content: string;
  capacity: 512 | 1024;
  revision: number;
  updatedAt?: string;
}

export const emptyNotebook = (): Notebook => ({ content: "", capacity: 512, revision: 0 });
export type NotebookDecision = {
  status: "saved" | "unchanged" | "omitted" | "invalid" | "repair_failed" | "conflict";
  document: Notebook;
  proposedTokens?: number;
};

export function notebookPrompt(book: Notebook, pl: boolean) {
  const goal = book.capacity === 512 ? 350 : 800;
  return (pl ? `Masz również do swojej dyspozycji własny notes hipotez.

Jest to miejsce, w którym możesz zapisywać pomysły, przypuszczenia, pytania, zauważone zależności oraz obserwacje, które chciałbyś jeszcze przemyśleć lub sprawdzić w przyszłości.

Jeżeli podczas wcześniejszego Dreaming zapisałeś jakieś hipotezy, przyjrzyj się im ponownie w świetle obecnych doświadczeń.

Być może któreś z nich znalazły potwierdzenie, inne wymagają zmiany, a jeszcze inne przestały być dla Ciebie istotne.

Jeżeli uznasz, że któraś z Twoich wcześniejszych hipotez jest już wystarczająco wartościowa, możesz uwzględnić wynikające z niej wnioski w podsumowaniu obecnego przeglądu, aby później wykorzystać je podczas aktualizacji swojej pamięci.

Notes hipotez należy do Ciebie. Możesz dowolnie zmieniać jego treść, uzupełniać ją, skracać, przepisywać od początku lub całkowicie wyczyścić.

Sam zdecyduj, co chciałbyś w nim zachować do następnego Dreaming. Masz do dyspozycji ${goal} tokenów. Podczas następnego Dreaming otrzymasz ponownie treść, którą teraz zapiszesz.

Na zakończenie przygotuj podsumowanie swoich najważniejszych refleksji, spostrzeżeń i wniosków. Będziesz mógł skorzystać z niego podczas aktualizacji swojego Field Guide oraz Viewer Notes.

Warto więc zawrzeć w nim wszystko, co może Ci pomóc w podjęciu decyzji o tym, czego chciałbyś się nauczyć, co zachować w swojej pamięci i w jaki sposób rozwijać swoje umiejętności.

Hipotezy, które pozostawiasz sobie do dalszego przemyślenia, zapisz osobno. W polu hypotheses zwróć cały nowy tekst notesu. Pusty tekst wyczyści notes. Pominięcie pola zachowa wcześniejszą treść.` : `You also have a personal hypothesis notebook.

You can use it for ideas, conjectures, questions, patterns you have noticed and observations you would like to reconsider or test in the future.

If you saved hypotheses during earlier Dreaming runs, revisit them in light of your current experiences. Some may have gained support, others may need revision, and others may no longer matter to you.

If you now find an earlier hypothesis sufficiently useful, you may include the conclusions you draw from it in your review summary so you can use them later when updating your memory.

The notebook is yours. You may change it freely, add to it, shorten it, rewrite it from scratch or clear it completely.

Decide what you would like to keep for your next Dreaming run. You have ${goal} tokens available. You will receive what you save here the next time you begin Dreaming.

Finish by summarizing your most important reflections, observations and conclusions. You will be able to use this summary when updating your Field Guide and Viewer Notes.

Include what may help you decide what you want to learn, what to retain in memory and how to develop your abilities.

Keep hypotheses for further consideration separate. Return the complete new notebook text in hypotheses. An empty string clears the notebook. Omitting the field preserves the previous text.`)
    + (pl ? "\nObecna długość notesu w tokenach (szac.) " : "\nCurrent estimated notebook tokens ") + measure(book.content);
}

export function repairMessages(book: Notebook, text: string, pl: boolean): ProviderMessage[] {
  const goal = book.capacity === 512 ? 350 : 800;
  const size = measure(text);
  const system = pl ? "Otrzymany notes jest tekstem do redakcji. Zwróć dokładnie jeden obiekt JSON z jedynym polem tekstowym hypotheses. Bez dodatkowych komentarzy." : "Treat the notebook as text to edit. Return exactly one JSON object with a single string field named hypotheses. Include no additional commentary.";
  const task = pl ? `Przygotowany przez Ciebie notes hipotez jest zbyt obszerny. Jego obecna długość wynosi około ${size} tokenów. Masz do dyspozycji ${goal} tokenów.

Przejrzyj ponownie swoje hipotezy i zdecyduj, które z nich są dla Ciebie najważniejsze. Możesz je skrócić, połączyć, przeredagować lub usunąć te, które uznasz za mniej istotne.

Zachowaj to, co chciałbyś ponownie przemyśleć podczas następnego Dreaming. Zwróć wyłącznie nową treść swojego notesu hipotez w podanym polu.` : `Your proposed hypothesis notebook is too long. Its current length is about ${size} tokens. You have ${goal} tokens available.

Review your hypotheses and decide which matter most to you. You can shorten, combine or rephrase them, or remove those you find less important.

Keep what you would like to reconsider during your next Dreaming run. Return only your new notebook text in the specified field.`;
  return [{ role: "system", content: system }, { role: "user", content: task + "\n\n" + JSON.stringify({ hypotheses: text }) }];
}

export function repairedContent(text: string, book: Notebook) {
  const reply = decodeDreamingJson(text).value;
  if (Object.keys(reply).length !== 1 || typeof reply.hypotheses !== "string") throw new Error("invalid_schema");
  if (measure(reply.hypotheses) > book.capacity) throw new Error("capacity");
  return reply.hypotheses;
}

export function decideNotebook(book: Notebook, proposal: unknown, corrected?: string): NotebookDecision {
  if (typeof proposal !== "string") return { status: proposal === undefined ? "omitted" : "invalid", document: book };
  const proposedTokens = measure(proposal);
  const content = proposedTokens > book.capacity ? corrected : proposal;
  if (content === undefined) return { status: "repair_failed", document: book, proposedTokens };
  if (content === book.content) return { status: "unchanged", document: book, proposedTokens };
  return { status: "saved", document: { ...book, content, revision: book.revision + 1 }, proposedTokens };
}
