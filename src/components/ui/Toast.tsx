import { useEffect, useState } from "react";
import { CheckCircle2, CircleAlert, X } from "lucide-react";

type ToastMessage = { id: number; message: string; tone: "success" | "error" };
const eventName = "lms-toast";
let nextId = 1;

/** Shows a short confirmation or error message in the corner of the screen. */
export function toast(message: string, tone: ToastMessage["tone"] = "success") {
  window.dispatchEvent(
    new CustomEvent<ToastMessage>(eventName, { detail: { id: nextId++, message, tone } }),
  );
}

export function Toaster() {
  const [messages, setMessages] = useState<ToastMessage[]>([]);
  useEffect(() => {
    const timers = new Set<number>();
    const onToast = (event: Event) => {
      const detail = (event as CustomEvent<ToastMessage>).detail;
      setMessages((current) => [...current.slice(-3), detail]);
      const timer = window.setTimeout(() => {
        setMessages((current) => current.filter((item) => item.id !== detail.id));
        timers.delete(timer);
      }, 5000);
      timers.add(timer);
    };
    window.addEventListener(eventName, onToast);
    return () => {
      window.removeEventListener(eventName, onToast);
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, []);
  return (
    <div className="toast-stack" aria-live="polite">
      {messages.map((item) => (
        <div
          className={`toast toast-${item.tone}`}
          role={item.tone === "error" ? "alert" : "status"}
          key={item.id}
        >
          {item.tone === "error" ? <CircleAlert size={18} /> : <CheckCircle2 size={18} />}
          <span>{item.message}</span>
          <button
            className="icon-btn bare"
            aria-label="Dismiss message"
            onClick={() => setMessages((current) => current.filter((m) => m.id !== item.id))}
          >
            <X size={15} />
          </button>
        </div>
      ))}
    </div>
  );
}
