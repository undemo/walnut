import type { LibraryClient, Result } from "@leaf/protocol";
import { type CSSProperties, useEffect, useState } from "react";
import { useStore } from "zustand";
import type { Studio } from "../shell/workspace.ts";
import { Accounts } from "./Accounts.tsx";
import { Segments, Slider, usePrefs } from "./Controls.tsx";
import { ModelSelect } from "./Model.tsx";
import { widths } from "./preferences.ts";
import "./agent-preview.css";

const sizes = { compact: "紧凑", standard: "标准", wide: "宽幅" };
function Sample() {
	const { size, opacity, blur } = useStore(usePrefs().state);
	return (
		<div
			className="float-stage"
			style={{ "--sample": `${widths[size] * 0.84}px` } as CSSProperties}
		>
			<div className="sample-code" aria-hidden="true">
				<span>\section&#123;Acoustics&#125;</span>
				<br />
				The wave reaches the wall.
				<br />
				We measure the delay.
				<br />
				<span>\begin&#123;equation&#125;</span>
				<br />
				　Δt = t₂ − t₁
				<br />
				<span>\end&#123;equation&#125;</span>
				<br />
				We compare two pulses.
			</div>
			<div className="sample-paper" aria-hidden="true">
				<b>Reflections in a Small Courtyard</b>
				<p>
					{"A short pulse reaches the wall and returns to the receiver. We compare direct and reflected signals. The measured interval depends on the path length, microphone height and distance to the source. ".repeat(
						4,
					)}
				</p>
			</div>
			<div className="float-sample agent">
				<div className="sample-head">
					Agent · 样式预览
					<small>
						{sizes[size]} · {opacity}% · {blur}px
					</small>
				</div>
				<div className="transcript">
					<div className="exchange">
						<div className="question">精简第二段，保留实验数据。</div>
						<div className="answer">已保留两组测量值，合并重复的实验步骤。</div>
					</div>
				</div>
			</div>
		</div>
	);
}
type Source = { studio: Studio } | { library: LibraryClient };
function DefaultModel({ source }: { source: Source }) {
	const prefs = usePrefs();
	const client = "studio" in source ? source.studio.ws.rpc : source.library;
	const [models, set] = useState<Result<"agent.listModels">["models"]>();
	const [error, warn] = useState("");
	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		const request =
			"call" in client
				? client.call("agent.listModels", {}, signal).then((r) => r.models)
				: client.models(signal);
		request.then(set).catch(() => {
			if (!signal.aborted) warn("暂时无法读取模型");
		});
		return () => controller.abort();
	}, [client]);
	return (
		<div className="setting">
			默认模型
			{models ? (
				<ModelSelect name="默认模型" models={models} prefs={prefs} />
			) : (
				<small>{error || "正在读取…"}</small>
			)}
		</div>
	);
}
export function AgentOptions({ source }: { source: Source }) {
	const { state } = usePrefs();
	const { size, radius, density, messages, instructions } = useStore(state);
	return (
		<>
			<Accounts
				address={
					"studio" in source
						? source.studio.ws.rpc.address
						: source.library.home
				}
			/>
			<Sample />
			<div className="setting-grid agent-settings">
				<div className="setting">
					<span>
						浮窗默认大小<small>宽 {widths[size]}px</small>
					</span>
					<Segments
						name="浮窗默认大小"
						items={sizes}
						value={size}
						choose={(size) => state.setState({ size, floatBox: null })}
					/>
				</div>
				<div className="setting">
					显示样式
					<Segments
						name="消息密度"
						items={{ normal: "舒适", dense: "紧凑" }}
						value={density}
						choose={(density) => state.setState({ density })}
					/>
					<Segments
						name="消息排版"
						items={{ bubble: "气泡", flat: "平铺" }}
						value={messages}
						choose={(messages) => state.setState({ messages })}
					/>
				</div>
				<Slider
					id="opacity"
					name="不透明度"
					min={45}
					max={96}
					step={1}
					unit="%"
				/>
				<Slider id="blur" name="模糊半径" min={0} max={18} step={1}>
					<label>
						圆角{" "}
						<select
							value={radius}
							onChange={(e) =>
								state.setState({ radius: Number(e.target.value) })
							}
						>
							{[8, 14, 20].map((r) => (
								<option value={r} key={r}>
									{r}px
								</option>
							))}
						</select>
					</label>
				</Slider>
			</div>
			<DefaultModel source={source} />
			<label className="setting prompt">
				<span>
					全局提示词<small>追加到系统提示末尾，仅对新会话生效。</small>
				</span>
				<textarea
					aria-label="全局提示词"
					rows={2}
					maxLength={4096}
					value={instructions}
					placeholder="例如，润色英文时保留公式与引用，用中文解释修改原因。"
					onChange={(e) => state.setState({ instructions: e.target.value })}
				/>
			</label>
		</>
	);
}
