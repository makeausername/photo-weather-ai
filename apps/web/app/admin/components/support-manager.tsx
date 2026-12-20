"use client";
import "../support-settings.css";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  emptySupport,
  placementNames,
  channelNames,
  supportChannels,
  supportPlacements,
  supportDate,
  type SupportConfig,
  type SupportChannel,
  type SupportReport,
} from "@photo-weather/shared";
import { useAdminPreview, useAdminRequest } from "./admin-data-context";
import { AdminIcon } from "./admin-icon";
import { SupportCard, SupportContent } from "../../../components/voluntary-support";

async function readImage(file: File) {
  if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 5 * 1024 * 1024)
    throw Error("请选择 5 MB 以内的 PNG 或 JPG 图片。");
  const image = await createImageBitmap(file);
  try {
    if (Math.min(image.width, image.height) < 128)
      throw Error("图片最短边需达到 128 像素，请使用清晰的原图。");
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1024 / Math.max(image.width, image.height));
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx || Math.min(canvas.width, canvas.height) < 128)
      throw Error("请先裁去收款码周围多余的内容。");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    let text = canvas.toDataURL("image/png").split(",")[1];
    if (!text || text.length > 480000) text = canvas.toDataURL("image/jpeg", 0.93).split(",")[1];
    if (!text || text.length > 480000) throw Error("图片过大，请裁剪到收款码区域后重试。");
    return text;
  } finally {
    image.close();
  }
}
function Stats() {
  const preview = useAdminPreview(),
    request = useAdminRequest();
  const [report, setReport] = useState<SupportReport>(),
    [range, choose] = useState(7),
    [tick, reload] = useState(0),
    [error, fail] = useState(false),
    [busy, loading] = useState(false);
  useEffect(() => {
    if (preview) return;
    const controller = new AbortController();
    loading(true);
    void request<SupportReport>("/admin/support/stats", {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((result) => {
        if (!controller.signal.aborted) {
          setReport(result);
          fail(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) loading(false);
      });
    return () => controller.abort();
  }, [preview, request, tick]);
  const start = report ? supportDate(Date.parse(report.today), range - 1) : "";
  const rows = report?.rows.filter((row) => row.day >= start) ?? [];
  function sum(placement?: string) {
    const selected = rows.filter((r) => !placement || r.placement === placement);
    const total = (key: "views" | "opens" | "wechatSaves" | "alipaySaves") =>
      selected.reduce((n, row) => n + row[key], 0);
    const wechat = total("wechatSaves"),
      alipay = total("alipaySaves");
    return { views: total("views"), opens: total("opens"), saves: wechat + alipay, wechat, alipay };
  }
  const totals = sum();
  return (
    <section className="ops-card vs-stats" id="support-stats">
      <div className="ops-title">
        <h2>访问统计</h2>
        <div className="ops-tabs">
          {[1, 7, 30].map((n) => (
            <button type="button" key={n} aria-pressed={range === n} onClick={() => choose(n)}>
              {n === 1 ? "今天" : n + " 天"}
            </button>
          ))}
        </div>
      </div>
      <div className="ops-caption">
        <span role="status">
          {preview
            ? "只读预览不读取统计"
            : error
              ? report
                ? "更新失败，保留上次结果。"
                : "读取失败，请刷新重试。"
              : report
                ? start + " 至 " + report.today + " · 北京时间"
                : "正在读取…"}
        </span>
        {!preview && (
          <button type="button" disabled={busy} onClick={() => reload((t) => t + 1)}>
            <AdminIcon name="refresh" />
            刷新
          </button>
        )}
      </div>
      {report && (
        <>
          <div className="vs-figures">
            {(
              [
                ["可见次数", totals.views],
                ["打开次数", totals.opens],
                ["点击保存", totals.saves],
              ] as const
            ).map(([label, n]) => (
              <div key={label}>
                <small>{label}</small>
                <strong>{n.toLocaleString("zh-CN")}</strong>
              </div>
            ))}
          </div>
          <div className="vs-table">
            <table>
              <thead>
                <tr>
                  <th>展示位置</th>
                  <th>可见</th>
                  <th>打开</th>
                  <th>保存点击</th>
                </tr>
              </thead>
              <tbody>
                {supportPlacements.map((p) => {
                  const v = sum(p);
                  return (
                    <tr key={p}>
                      <th scope="row">{placementNames[p]}</th>
                      <td>{v.views}</td>
                      <td>{v.opens}</td>
                      <td>{v.saves}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="ops-meta">
            保存点击 · 微信 {totals.wechat} 次 · 支付宝 {totals.alipay} 次
          </p>
        </>
      )}
      <p className="ops-meta">
        入口至少一半可见满 0.5
        秒或被点击，记一次展示。重复打开和点击分别计次。静态收款码无法确认图片是否保存或款项是否到账。
      </p>
    </section>
  );
}
export function SupportManager() {
  const preview = useAdminPreview(),
    request = useAdminRequest();
  const [draft, setDraft] = useState<SupportConfig | undefined>(preview ? emptySupport : undefined);
  const saved = useRef<SupportConfig>(emptySupport);
  const [busy, wait] = useState(false),
    [message, notify] = useState(""),
    [error, fail] = useState(""),
    [attempt, retry] = useState(0);
  const [style, select] = useState<"sun" | "stars" | "weather" | "map">("sun");
  useEffect(() => {
    if (preview) return;
    const c = new AbortController();
    void request<SupportConfig>("/admin/support", { signal: c.signal, cache: "no-store" })
      .then((config) => {
        if (!c.signal.aborted) {
          saved.current = config;
          setDraft(config);
          fail("");
        }
      })
      .catch(() => {
        if (!c.signal.aborted) fail("读取配置失败，请检查权限或网络。");
      });
    return () => c.abort();
  }, [request, preview, attempt]);
  const dirty =
    draft &&
    (draft.enabled !== saved.current.enabled ||
      draft.title !== saved.current.title ||
      draft.thanks !== saved.current.thanks ||
      supportChannels.some((channel) => draft[channel] !== saved.current[channel]) ||
      supportPlacements.some(
        (p) => draft.placements.includes(p) !== saved.current.placements.includes(p),
      ));
  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function update(changes: Partial<SupportConfig>) {
    setDraft((current) => current && { ...current, ...changes });
    notify("");
    fail("");
  }
  async function upload(channel: SupportChannel, file: File) {
    wait(true);
    fail("");
    notify("正在处理图片…");
    try {
      update({ [channel]: await readImage(file) });
      notify("请核对预览并保存设置。");
    } catch (err) {
      fail(
        err instanceof DOMException
          ? "无法解析图片，请更换清晰的 PNG 或 JPG。"
          : (err as Error).message,
      );
      notify("");
    } finally {
      wait(false);
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft || busy || preview) return;
    if (!draft.title.trim() || !draft.thanks.trim()) {
      fail("请填写标题和感谢文案。");
      return;
    }
    if (draft.enabled && (!draft.placements.length || !(draft.alipay || draft.wechat))) {
      fail("请上传收款码并至少选择一个展示位置。");
      return;
    }
    const changes = {
      ...draft,
      wechat: draft.wechat === saved.current.wechat ? undefined : draft.wechat,
      alipay: draft.alipay === saved.current.alipay ? undefined : draft.alipay,
    };
    if (
      draft.enabled &&
      (!saved.current.enabled || changes.wechat || changes.alipay) &&
      !window.confirm("收款码将在所选页面公开。已核对收款人和图片，确认启用吗？")
    )
      return;
    wait(true);
    fail("");
    notify("正在保存…");
    try {
      const result = await request<SupportConfig>("/admin/support", {
        method: "PATCH",
        body: JSON.stringify(changes),
      });
      saved.current = result;
      setDraft(result);
      notify(
        result.enabled
          ? "已保存，入口已启用。请再次核对下方最终收款码。"
          : "已保存，前台入口已关闭。",
      );
    } catch (err) {
      notify("");
      fail((err as Error).message);
    } finally {
      wait(false);
    }
  }
  if (!draft)
    return (
      <div role="status">
        {error || "正在加载打赏设置…"}
        {error && (
          <button type="button" onClick={() => retry((n) => n + 1)}>
            重新加载
          </button>
        )}
      </div>
    );
  const hasCode = !!(draft.wechat || draft.alipay);
  return (
    <div className="ops-stack vs-management">
      <div className="vs-config">
        <form className="ops-card vs-form" onSubmit={save}>
          <fieldset disabled={busy || preview}>
            <div className="ops-title">
              <h2>打赏管理</h2>
              <a href="#support-stats">
                访问统计
                <AdminIcon name="chart" />
              </a>
            </div>
            <label className="vs-toggle">
              <input
                type="checkbox"
                checked={draft.enabled}
                disabled={!hasCode}
                onChange={(e) => update({ enabled: e.target.checked })}
              />
              开启自愿支持<span>{saved.current.enabled ? "当前已开启" : "当前已关闭"}</span>
            </label>
            <p className="ops-meta">
              未上传收款码时入口隐藏。仅上传可公开的收款码，请裁去个人资料并保留白边。支持
              PNG、JPG，单张不超过 5 MB。
            </p>
            {supportChannels.map((channel) => (
              <div className="vs-upload" key={channel}>
                <div>
                  <b>{channelNames[channel]}收款码</b>
                  <small>{draft[channel] ? "已添加" : "未上传"}</small>
                </div>
                <div>
                  {draft[channel] && (
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          window.confirm(
                            "从当前草稿移除" + channelNames[channel] + "收款码？保存后生效。",
                          )
                        )
                          update({
                            [channel]: null,
                            enabled:
                              draft.enabled && !!draft[channel === "wechat" ? "alipay" : "wechat"],
                          });
                      }}
                    >
                      移除
                    </button>
                  )}
                  <label className="vs-file">
                    {draft[channel] ? "更换" : "上传图片"}
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      aria-label={channelNames[channel] + "收款码"}
                      name={channel}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file) void upload(channel, file);
                      }}
                    />
                  </label>
                </div>
              </div>
            ))}
            <label className="vs-field">
              卡片标题
              <input
                name="title"
                autoComplete="off"
                maxLength={32}
                value={draft.title}
                required
                onChange={(e) => update({ title: e.target.value })}
              />
            </label>
            <label className="vs-field">
              感谢文案
              <textarea
                name="thanks"
                rows={3}
                maxLength={120}
                value={draft.thanks}
                required
                onChange={(e) => update({ thanks: e.target.value })}
              />
            </label>
            <fieldset className="vs-placement">
              <legend>展示位置</legend>
              {supportPlacements.map((p) => (
                <label key={p}>
                  <input
                    type="checkbox"
                    name="placements"
                    checked={draft.placements.includes(p)}
                    onChange={(e) =>
                      update({
                        placements: e.target.checked
                          ? [...draft.placements, p]
                          : draft.placements.filter((x) => x !== p),
                      })
                    }
                  />
                  {placementNames[p]}
                </label>
              ))}
            </fieldset>
            <div className="vs-controls">
              <button type="submit" disabled={!dirty}>
                保存设置
              </button>
              <button type="button" disabled={!dirty} onClick={() => update(saved.current)}>
                撤销修改
              </button>
            </div>
          </fieldset>
          <p role="status">
            {preview ? "本地界面预览，不执行保存。" : message || (dirty ? "尚未保存" : "")}
          </p>
          {error && <p role="alert">{error}</p>}
        </form>
        <aside className="ops-card vs-preview">
          <div className="ops-title">
            <h2>手机预览</h2>
            <select
              aria-label="预览风格"
              value={style}
              onChange={(e) => select(e.target.value as typeof style)}
            >
              {(["sun", "stars", "map", "weather"] as const).map((v) => (
                <option key={v} value={v}>
                  {placementNames[v]}
                </option>
              ))}
            </select>
          </div>
          <SupportCard title={draft.title} placement={style}>
            <span className="vs-trigger">♡ 支持逐光天气</span>
          </SupportCard>
          <SupportContent thanks={draft.thanks} codes={draft} preview />
          <p className="ops-meta">预览不会增加访问统计。</p>
        </aside>
      </div>
      <Stats />
    </div>
  );
}
