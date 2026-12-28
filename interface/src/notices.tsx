import { X } from "lucide-react";
import { useEffect } from "react";
import { useEvents, usePicture, type Event } from "./core";
import { taskName } from "./state";
import { useUi } from "./ui";
import { assetOf } from "./work";

function noticeFor(event: Event) {
  const { assets, tasks } = usePicture.getState();
  const id = assetOf(event);
  const name = assets.find(a => a.id === id)?.name;
  if (!name) return;
  if (event.type === "contact" && event.status === "no") return { tone: "bad" as const, text: name + " lost contact", asset: id };
  if (event.type === "contact" && event.status === "yes") return { text: name + " is back in contact", asset: id };
  if (event.type !== "task") return;
  const { taskId, state, reason } = event.update;
  const action = tasks.find(t => t.id === taskId)?.action;
  if (!action) return;
  const what = taskName(action) + " " + taskId;
  if (state === "running" && !reason) return { text: name + " started", detail: what, asset: id };
  if (state === "done") return { text: name + " finished", detail: what, asset: id };
  if (state === "failed") return { tone: "bad" as const, text: name + " failed " + what, detail: reason, asset: id };
}

export function Notices() {
  const notices = useUi(u => u.notices);
  useEffect(() => {
    const opened = Date.now();
    return useEvents.subscribe((events, old) => {
      for (const event of events.slice(old.length)) {
        const at = Date.parse("receivedAt" in event ? event.receivedAt : event.decidedAt);
        const notice = at > opened && noticeFor(event);
        if (notice) useUi.getState().tell(notice);
      }
    });
  }, []);
  return (
    <div className="notices" role="status">
      {notices.map(({ id, tone, text, detail, asset }) => (
        <div key={id} data-tone={tone}>
          <button onClick={() => { if (asset) useUi.getState().select({ type: "asset", id: asset }); }}><b>{text}</b>{detail && <span>{detail}</span>}</button>
          <button className="icon-button" title="Dismiss" onClick={() => useUi.getState().dismiss(id)}><X /></button>
        </div>
      ))}
    </div>
  );
}
