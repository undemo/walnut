import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { Dialog } from "../shell/Dialog.tsx";
import { useStudio } from "../shell/workspace.ts";
import { modes, palettes } from "./preferences.ts";
import { Shortcuts } from "./Shortcuts.tsx";
import "./settings.css";

const sections = [
	"外观与配色",
	"快捷键",
	"编辑器与 PDF",
	"Agent 与模型",
	"双语",
];

function Mode() {
	const { state } = useStudio().prefs;
	const selected = useStore(state, (s) => s.mode);
	return (
		<div className="setting">
			<span>
				明暗模式<small>跟随系统时自动切换白天和夜间</small>
			</span>
			<div className="segments">
				{Object.entries(modes).map(([mode, name]) => (
					<button
						type="button"
						key={mode}
						aria-pressed={selected === mode}
						onClick={() => state.setState({ mode })}
					>
						{name}
					</button>
				))}
			</div>
		</div>
	);
}
function Accent() {
	const { state } = useStudio().prefs;
	const value = useStore(state, (s) => s.accent);
	return (
		<label>
			强调色{" "}
			<input
				type="color"
				aria-label="强调色"
				value={
					value ||
					getComputedStyle(document.documentElement)
						.getPropertyValue("--accent")
						.trim()
				}
				onChange={(e) => state.setState({ accent: e.target.value })}
			/>
			<button type="button" onClick={() => state.setState({ accent: "" })}>
				还原
			</button>
		</label>
	);
}
function Appearance() {
	const { state } = useStudio().prefs;
	const selected = useStore(state, (s) => s.palette);
	return (
		<>
			<Mode />
			<div className="setting">
				<span>
					全局预设配色<small>每套配色均含白天和夜间两版</small>
				</span>
				<Accent />
				<div className="swatches">
					{Object.entries(palettes).map(([palette, name]) => (
						<button
							type="button"
							key={palette}
							aria-pressed={selected === palette}
							onClick={() => state.setState({ palette })}
						>
							<span className="swatch" data-palette={palette}>
								<i />
								<i />
								<i />
							</span>
							{name}
						</button>
					))}
				</div>
			</div>
		</>
	);
}
function Slider({
	name,
	id,
	max,
}: {
	name: string;
	id: "editor" | "ui" | "opacity";
	max: number;
}) {
	const { state } = useStudio().prefs;
	const v = useStore(state, (s) => s[id]);
	const opacity = id === "opacity";
	return (
		<label className="setting">
			{name}
			<input
				type="range"
				min={opacity ? 45 : 12}
				max={max}
				step={opacity ? 1 : 0.5}
				value={v}
				onChange={(e) => state.setState({ [id]: e.target.valueAsNumber })}
			/>
			<output>
				{v}
				{opacity ? "%" : "px"}
			</output>
		</label>
	);
}

function Models() {
	const { ws, open } = useStudio();
	const [names, set] = useState<string[]>();
	useEffect(() => {
		void ws.rpc
			.call("agent.listModels", {})
			.then((r) => set(r.models.map((m) => m.name)))
			.catch(ws.fault);
	}, [ws]);
	return (
		<div className="setting">
			{names
				? names.join("、") ||
					"未配置模型凭据。请在服务启动环境配置 OPENROUTER_API_KEY。"
				: "正在读取模型…"}
			<button
				type="button"
				onClick={() => {
					open(null);
					ws.agent.show(true);
				}}
			>
				打开 Agent
			</button>
		</div>
	);
}

function Writing() {
	const { state } = useStudio().prefs;
	const checked = useStore(state, (s) => s.follow);
	return (
		<label className="setting">
			<span>
				换段后 PDF 跟随源码<small>滚动 PDF 暂停跟随，跳转后恢复</small>
			</span>
			<input
				type="checkbox"
				checked={checked}
				onChange={(e) => state.setState({ follow: e.target.checked })}
			/>
		</label>
	);
}
function Fonts() {
	return (
		<div className="font-preview">
			<Slider id="ui" name="界面字号" max={18} />
			<Slider id="editor" name="编辑器字号" max={20} />
		</div>
	);
}
function Glass() {
	return (
		<div className="glass">
			<Slider id="opacity" name="Agent 浮窗不透明度" max={96} />
			<div className="glass-demo">
				<span>
					\section&#123;Microphone Height&#125; % A timing experiment in a small
					courtyard
					<br />
					The first pulse arrives at the wall just before the reflected wave.
				</span>
				<div>Agent · 实时预览</div>
			</div>
		</div>
	);
}
function Bilingual() {
	const { ws, open } = useStudio();
	const dual = useStore(ws.bilingual.state, (s) => s.shown);
	return (
		<div className="setting">
			中英文联动编辑
			<button
				type="button"
				onClick={() => {
					ws.bilingual.toggle();
					open(null);
				}}
			>
				{dual ? "退出双语" : "开启双语"}
			</button>
		</div>
	);
}
function Content({ index }: { index: number }) {
	const { prefs } = useStudio();
	const { keys, invert } = useStore(prefs.state);
	switch (index) {
		case 0:
			return (
				<>
					<Appearance />
					<Glass />
					<Fonts />
					<label className="setting">
						<span>
							夜间模式 PDF 反色<small>默认保持白纸，开启后仅改变预览</small>
						</span>
						<input
							type="checkbox"
							checked={invert}
							onChange={(e) =>
								prefs.state.setState({ invert: e.target.checked })
							}
						/>
					</label>
				</>
			);
		case 1:
			return (
				<Shortcuts keys={keys} set={(keys) => prefs.state.setState({ keys })} />
			);
		case 2:
			return <Writing />;
		case 3:
			return <Models />;
		default:
			return <Bilingual />;
	}
}
export function Settings() {
	const [index, select] = useState(0);
	const { open } = useStudio();
	return (
		<Dialog name="walnut 设置" style="settings">
			<div className="settings-body">
				<div className="sections">
					<h2>walnut 设置</h2>
					{sections.map((s, i) => (
						<button
							type="button"
							key={s}
							aria-current={index === i}
							onClick={() => select(i)}
						>
							{s}
						</button>
					))}
				</div>
				<div className="settings-main">
					<h2>
						{sections[index]}
						<button
							type="button"
							aria-label="关闭设置"
							onClick={() => open(null)}
						>
							×
						</button>
					</h2>
					<div className="settings-content">
						<Content index={index} />
					</div>
				</div>
			</div>
		</Dialog>
	);
}
