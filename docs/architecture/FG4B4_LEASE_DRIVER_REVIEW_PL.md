# FG-4B4 Lease Driver, zakres audytowy

- `runSingleDreaming053Lease.ts`: sterownik odnowień co domyślnie 8 s, jedna kolejka operacji zmieniających rewizję; CAS owner/epoch/expiry w magazynie 053; zatrzymanie po błędzie odnowienia, STOP, `pause` przed opuszczeniem własności. Zdarzenie STOP dostarcza AbortSignal do zewnętrznego providera. Provider musi obsługiwać AbortSignal, aby faktycznie anulować żądanie sieciowe.
- `resumeSingleDreaming053.ts`: nowe opt-in wejście do **pojedynczego segmentu** istniejącego biegu 053; `withWorkflowOwnership` obejmuje `read`/`claim`, provider, checkpointy, settlement i pause. Kolejny segment odzyskuje ownership przez nowy claim/epoch. Nie włącza starego UI ani nie zmienia historycznego Resume 052.
- `startSingleDreaming053.ts` z poprzedniego etapu wstawia nowy bieg jako `paused`. Te dwie ścieżki mogą być wywołane kolejno przez nowego callera, ale nie są jeszcze podpięte do produkcyjnego widoku Dreaming ani do providera.
- Settlement pozostaje dedykowanym natywnym fixed-operation (V1/V2) i wymaga niezależnego audytu rzeczywistej transakcji/rollback/updated/conflict. Testy sterownika używają pamięciowego fake store.
- Nie przetestowano natywnego Rust/Cargo/Tauri, Web Locks między procesami, ciągłego providers' streaming ani STOP/Resume end-to-end. Nie instalować. Nie aktywować migracji 053 przed FG-5/FG-6.

## Warunki przyjęcia późniejszego UI

1. Wszyscy provider callers korzystają z `context.signal`, `checkpoint`, `settleMemory`; żadna stara operacja write.
2. UI STOP abortuje segment i czeka na `pause`; nie próbuje publikować po wygaśnięciu lease.
3. V2 zapisuje i analizuje hipotezy przed settlementem zgodnie z kontraktem natywnym.
4. Crash recovery respektuje istniejące lease; brak automatycznego przejęcia przed końcem epoki.
5. Audyt testuje rzeczywistą 053 SQLite i cross-process startup/restore lifecycle.
