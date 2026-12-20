"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import {
  supportChannels,
  channelNames,
  type SupportChannel,
  type SupportInfo,
  type SupportCodes,
  type SupportPlacement,
  type SupportAction,
} from "@photo-weather/shared";
import { publicApiFetch } from "./api-client";

const SupportContext = createContext<SupportInfo | null>(null);
export function SupportProvider({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [info, set] = useState<SupportInfo | null>(null);
  useEffect(() => {
    let controller: AbortController | undefined;
    function refresh() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      void publicApiFetch<{ info: SupportInfo | null }>("/support", { cache: "no-store", signal })
        .then((data) => {
          if (!signal.aborted) set(data.info);
        })
        .catch(() => {
          if (!signal.aborted) set(null);
        });
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [path]);
  return <SupportContext.Provider value={info}>{children}</SupportContext.Provider>;
}
const icons = {
  heart: "M12 21C9 18 2 14 2 8a5 5 0 0 1 10-1 5 5 0 0 1 10 1c0 6-7 10-10 13Z",
  coffee: "M4 9h13v6a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6zM17 10h2a3 3 0 0 1 0 6h-2M7 6V3m4 3V2m4 4V3",
  save: "M12 2v13m-5-5 5 5 5-5M4 15v6h16v-6",
  close: "M5 5l14 14M17 5 5 17",
};
function Mark({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="20"
      height="20"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

function record(placement: SupportPlacement, revision: number, action: SupportAction) {
  void publicApiFetch("/support/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ placement, revision, action }),
    keepalive: true,
  }).catch(() => {
    /* Analytics must not interrupt the forecast. */
  });
}

export function SupportEntry({ placement }: { placement: SupportPlacement }) {
  const info = useContext(SupportContext);
  const path = usePathname();
  if (!info?.enabled || !info.placements.includes(placement)) return null;
  return <Entry key={path + ":" + info.revision} info={info} placement={placement} />;
}

function Entry({ placement, info }: { placement: SupportPlacement; info: SupportInfo }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { revision } = info;
  const viewed = useRef(false);
  function view() {
    if (!viewed.current) {
      viewed.current = true;
      record(placement, revision, "views");
    }
  }
  useEffect(() => {
    const button = trigger.current;
    if (!button || !window.IntersectionObserver) return;
    let visible = false;
    let timer: ReturnType<typeof setTimeout>;
    function check() {
      clearTimeout(timer);
      if (visible && !document.hidden && !viewed.current) timer = setTimeout(view, 500);
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = (entry?.intersectionRatio ?? 0) >= 0.5;
        check();
      },
      { threshold: [0.5], rootMargin: "0px 0px -64px 0px" },
    );
    observer.observe(button);
    document.addEventListener("visibilitychange", check);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [placement, revision]);
  const button = (
    <button
      className="vs-trigger"
      ref={trigger}
      type="button"
      aria-haspopup="dialog"
      onClick={() => {
        view();
        record(placement, revision, "opens");
        setOpen(true);
      }}
    >
      <Mark name="heart" />
      {placement === "footer" ? "支持本站" : "支持逐光天气"}
    </button>
  );
  return (
    <>
      {placement === "footer" ? (
        button
      ) : (
        <SupportCard title={info.title} placement={placement}>
          {button}
        </SupportCard>
      )}
      {open && <SupportDialog info={info} placement={placement} close={() => setOpen(false)} />}
    </>
  );
}

export function SupportCard({
  placement,
  title,
  children,
}: {
  placement: SupportPlacement;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className={"vs-card vs-" + placement}>
      <h2>{title}</h2>
      <p>喜欢逐光天气，欢迎请我喝杯咖啡。</p>
      {children}
    </section>
  );
}

export function SupportContent({
  thanks,
  codes,
  preview,
  onSave,
  onClose,
}: {
  thanks: string;
  codes: SupportCodes;
  preview?: boolean;
  onSave?: (channel: SupportChannel) => void;
  onClose?: () => void;
}) {
  const available = supportChannels.filter((c) => codes[c]);
  const [choice, pick] = useState<SupportChannel>();
  const channel = choice && codes[choice] ? choice : available[0];
  const label = channel ? channelNames[channel] : "";
  const bytes = channel ? codes[channel] : null;
  // Large draft previews can be JPEG. The API always returns normalized PNG.
  const src = bytes
    ? (bytes.startsWith("/9j/") ? "data:image/jpeg;base64," : "data:image/png;base64,") + bytes
    : "";
  return (
    <div className="vs-body">
      <div className="vs-symbol">
        <Mark name="coffee" />
      </div>
      <h2>谢谢你支持逐光天气</h2>
      <p>{thanks}</p>
      <p>金额随意，所有功能都免费。</p>
      {available.length > 1 && (
        <div className="vs-switch">
          {available.map((c) => (
            <button type="button" key={c} aria-pressed={channel === c} onClick={() => pick(c)}>
              <i data-kind={c} />
              {channelNames[c]}
            </button>
          ))}
        </div>
      )}
      {channel ? (
        <>
          <div className="vs-code">
            <img key={channel} width="232" height="232" alt={label + "收款码"} src={src} />
          </div>
          <p className="vs-guide">
            {preview
              ? "请扫码核对收款人，确认无误后再启用。"
              : "可长按保存图片，用" + label + "扫一扫从相册识别。付款前请核对收款人。"}
          </p>
          {!preview && (
            <div className="vs-actions">
              <a
                href={src}
                download={"逐光天气-" + label + "收款码.png"}
                onClick={() => onSave?.(channel)}
              >
                <Mark name="save" />
                保存收款码
              </a>
              <button type="button" onClick={onClose}>
                返回页面
              </button>
            </div>
          )}
        </>
      ) : (
        <p className="vs-placeholder">上传后在这里预览收款码</p>
      )}
    </div>
  );
}
function SupportDialog({
  info,
  placement,
  close,
}: {
  info: SupportInfo;
  placement: SupportPlacement;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [codes, set] = useState<SupportCodes | null>();
  const { revision } = info;
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const controller = new AbortController();
    void publicApiFetch<SupportCodes>(
      "/support/codes?placement=" + placement + "&revision=" + revision,
      { cache: "no-store", signal: controller.signal },
    )
      .then((data) => {
        if (!controller.signal.aborted) set(data.wechat || data.alipay ? data : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) set(null);
      });
    return () => {
      controller.abort();
      node.close();
    };
  }, [placement, revision]);
  return (
    <dialog
      className="vs-dialog"
      ref={dialog}
      aria-label="支持逐光天气"
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className="vs-panel">
        <button type="button" className="vs-close" onClick={close} aria-label="关闭打赏窗口">
          <Mark name="close" />
        </button>
        {codes ? (
          <SupportContent
            thanks={info.thanks}
            codes={codes}
            onSave={(c) =>
              record(placement, revision, c === "wechat" ? "wechatSaves" : "alipaySaves")
            }
            onClose={close}
          />
        ) : (
          <p className="vs-wait" role="status">
            {codes === null ? "收款码暂不可用，请刷新页面后重试。" : "正在读取收款码…"}
          </p>
        )}
      </div>
    </dialog>
  );
}
