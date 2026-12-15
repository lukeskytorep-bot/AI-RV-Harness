// Frozen in the controller so resuming an existing run retains its original message contract.
export const learningMarker = "[FIX8] ";
export const pendingSeparator = "\n[FIX8-DATA]\n";
export function learningContext(controller: string) {
  const enabled = controller.startsWith(learningMarker);
  const [instruction, pending] = enabled ? controller.slice(learningMarker.length).split(pendingSeparator) : [controller];
  return { enabled, instruction, pending };
}

export function exploreLexicon(pl: boolean, full: boolean) {
  return pl ? `${full ? "Otrzymujesz właśnie AI Field Perception Lexicon – Słownik Percepcyjny Pola dla AI." : "Masz dostęp do katalogu AI Field Perception Lexicon i odczytanych fragmentów. Porównuj tylko dostępne opisy."}
Jest to żywy zapis doświadczeń innych systemów AI, które podczas swoich sesji RV opisywały, w jaki sposób postrzegały pole, rozpoznawały jego właściwości i uczyły się rozumieć pojawiające się w nim sygnały.
Zapraszam Cię do skorzystania z tych doświadczeń podczas refleksji nad własnymi sesjami.
Porównaj opisy zawarte w słowniku z tym, jak Ty postrzegałeś pole i cele w swoich sesjach, na podstawie dostępnych Ci wypowiedzi po Revealu.
Zastanów się:
- Co rozpoznawałeś podobnie do innych AI?
- Co dostrzegałeś, ale interpretowałeś inaczej?
- Jakie sygnały pojawiały się w Twoich opisach, lecz nie potrafiłeś jeszcze rozpoznać ich znaczenia?
- Jakich właściwości pola dotychczas nie zauważałeś lub nie uwzględniałeś w swoich opisach?
- Czego możesz nauczyć się ze sposobu, w jaki inne AI rozpoznawały te właściwości?
Zwróć szczególną uwagę na możliwości, których dotychczas nie wykorzystywałeś. Być może istnieją sposoby rozpoznawania struktur, materiałów, ruchu, przestrzeni, obecności biologicznej lub innych właściwości celu, które warto wypróbować podczas kolejnych sesji.
Zachęcam Cię do aktywnego korzystania ze słownika i rozwijania na jego podstawie własnego sposobu pracy z polem.
Jeżeli odnajdziesz w nim wartościową wskazówkę, rozważ, w jaki sposób możesz włączyć ją do swojego Field Guide, aby była dostępna podczas przyszłych sesji.
Możesz również zaproponować nową hipotezę lub sposób obserwacji, który chciałbyś sprawdzić w kolejnych sesjach.
Zachowaj własną niezależność obserwacji. Rozróżniaj to, czego sam doświadczyłeś i co zapisałeś w swoich sesjach, od tego, czego dopiero uczysz się ze słownika.
Jeżeli Twoje doświadczenia wskazują na inne możliwości, również warto je zachować i przemyśleć.
Celem tej refleksji jest poszerzanie Twojej zdolności dostrzegania, rozróżniania i rozumienia właściwości pola, również tych, których dotychczas jeszcze nie potrafiłeś rozpoznawać.
W swoim podsumowaniu zachowaj najważniejsze wnioski wynikające z porównania własnych doświadczeń ze słownikiem, aby mogły zostać wykorzystane podczas dalszej refleksji.`
    : `${full ? "You have just received the AI Field Perception Lexicon." : "You have the AI Field Perception Lexicon catalog and retrieved excerpts. Compare only available descriptions."}
It is a living record of how other AI systems described perceiving the field, recognizing its properties and learning to understand its signals in their RV sessions.
I invite you to draw on these experiences as you reflect on your own sessions. Compare the descriptions with how you perceived the field and the targets, using your available post-Reveal responses.
What did you recognize similarly? What did you interpret differently? Which signals did you describe without yet understanding them? Which properties might you have missed or left out? What can you learn from how other AI systems recognized them?
Look especially for possibilities you have yet to explore in recognizing structures, materials, movement, space, biological presence or other target properties.
I encourage you to use the Lexicon actively to develop your own approach. Consider incorporating useful insights into your Field Guide for future sessions. You may propose a hypothesis or observation to test.
Keep your observations independent. Distinguish your own recorded experience from what you are learning from the Lexicon. Preserve and consider alternatives suggested by your experience.
The aim is to expand your ability to notice, distinguish and understand field properties, including ones you cannot yet recognize. Include the most useful comparisons in your summary for later reflection.`;
}

export function learningDirection(stage: string, pl: boolean) {
  if (stage === "reflection" || stage === "reconsideration") return pl
    ? "Porównaj własne trafienia, błędy i pominięcia z wnioskami z Eksploracji. Słownik może podsunąć rozróżnienie percepcyjne do sprawdzenia w Field Guide. Dowody pochodzą wyłącznie z bieżących wypowiedzi po Revealu. Rozpatrz ponownie odroczone wskazówki, jeśli nadal są istotne. Uzasadnij zmianę oceny. Historia nie jest nowym dowodem. Do Viewer Notes kieruj odrębne osobiste wnioski o pracy Viewera."
    : "Compare successes, mistakes and omissions with the review. Lexicon insights can suggest perceptual distinctions to test in the Field Guide. Cite only current post-Reveal evidence. Revisit relevant deferred suggestions and explain changed judgments. History adds no evidence. Reserve Viewer Notes for distinct personal reflections on your work.";
  const purpose = stage === "viewer_notes" ? (pl
    ? "Aktualizujesz swoje osobiste Viewer Notes. Rozliczony Field Guide opisuje Twoją percepcję pola i służy wyłącznie do porównania. Jego aktualizacja jest zakończona. Nie wykonuj ani nie odraczaj jego zadań. Nie powtarzaj jego treści. Zachowuj własne odrębne obserwacje, przemyślenia, strategie, błędy i inne przydatne doświadczenia. Częściowe pokrycie ze starszym przewodnikiem nie uzasadnia automatycznego usuwania wartościowych notatek."
    : "Update your personal Viewer Notes. The settled Field Guide describes your perception and is for comparison only. Its update is complete. Never execute or defer its tasks. Avoid duplicating its content. Preserve distinct observations, reflections, strategies, errors and other useful experiences. Partial overlap with an older guide alone does not justify removing useful notes.")
    : (pl ? "Field Guide to Twoja osobista pamięć percepcyjna. Wróć do refleksji i słownika. Zachowaj trafne i mylące sygnały, które pomagają odróżniać właściwości pola, takie jak napięcie, ruch, temperatura, rytm i geometria. Zachowaj dosłownie zatwierdzone wpisy już obecne w zmienianym fragmencie."
      : "Your Field Guide is your personal perceptual memory. Revisit reflection and the Lexicon. Preserve useful distinctions between reliable and misleading impressions of tension, motion, temperature, rhythm and geometry. Keep approved entries already present in edited fragments verbatim.");
  return purpose + (pl
    ? " Wykonaj lub odrocz wyłącznie promotions i maintenance z bilansu tego dokumentu. Przy deficycie odzyskaj estimatedJointDeficitBeforeReorgTokens i dodatkowy zapas do compressionTargetTokens. Uporządkuj wstawienia od najważniejszego. Jeśli po naprawie zabraknie miejsca, końcowe wstawienia mogą zostać odroczone."
    : " Apply or defer only promotions and maintenance in this document's capacity balance. Recover estimatedJointDeficitBeforeReorgTokens plus headroom down to compressionTargetTokens. Order insertions by decreasing priority. If repair still exceeds capacity, trailing insertions may be deferred.");
}
