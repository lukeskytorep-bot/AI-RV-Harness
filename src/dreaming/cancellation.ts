export class DreamingCancellation extends DOMException {
  constructor(readonly source: "user_stop" | "panel_unmounted") { super(source, "AbortError"); }
}
