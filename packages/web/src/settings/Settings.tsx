import type { LibraryClient } from "@leaf/protocol";
import { useState } from "react";
import { useStore } from "zustand";
import { Glossary } from "../glossary.tsx";
import { Dialog } from "../shell/Dialog.tsx";
import { presets } from "../shell/layout.ts";
import type { Studio } from "../shell/workspace.ts";
import { AgentOptions } from "./AgentOptions.tsx";
import { Options, Segments, Slider, Toggle, usePrefs } from "./Controls.tsx";
import { EditorOptions } from "./EditorOptions.tsx";
import { modes, type Preferences, palettes } from "./preferences.ts";
import { Shortcuts } from "./Shortcuts.tsx";
import { TexResources } from "./TexResources.tsx";
import "./settings.css";

const sections = [
	"外观与配色",
	"编辑器",
	"Agent",
	"快捷键",
	"双语与布局",
	"TeX 资源",
	...(window.walnut ? ["论文库" as const] : []),
] as const;
function Accent() {
	const { state } = usePrefs();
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
	const { state } = usePrefs();
	const { palette: selected, mode, flash } = useStore(state);
	return (
		<>
			<div className="setting">
				明暗模式
				<Segments
					name="明暗模式"
					items={modes}
					value={mode}
					choose={(mode) => state.setState({ mode })}
				/>
			</div>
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
			<div className="setting-grid">
				<Slider name="界面字号" id="ui" max={18} />
				<label className="setting">
					PDF 跳转高亮
					<input
						type="color"
						aria-label="PDF 跳转高亮"
						value={flash}
						onChange={(e) => state.setState({ flash: e.target.value })}
					/>
				</label>
				<Toggle name="夜间模式 PDF 反色" note="默认保留白色纸面" id="invert" />
			</div>
		</>
	);
}
function Layout({ studio }: { studio: Studio }) {
	const ui = studio.ws.bilingual;
	const { error } = useStore(ui.state);
	return (
		<>
			<div className="setting">
				当前项目
				<button type="button" onClick={() => studio.layout("reset")}>
					重置布局
				</button>
			</div>

			<div className="setting glossary">
				<Glossary ui={ui} />
				{error && <p role="alert">{error}</p>}
			</div>
		</>
	);
}
type Source = { studio: Studio } | { library: LibraryClient };
function Content({
	section,
	source,
}: {
	section: (typeof sections)[number];
	source: Source;
}) {
	const { state } = usePrefs();
	const { keys, layout } = useStore(state);
	switch (section) {
		case "论文库":
			return (
				<div className="setting">
					<span>
						论文库位置
						<small style={{ overflowWrap: "anywhere" }}>
							{window.walnut?.library}
						</small>
					</span>
					<button type="button" onClick={() => window.walnut?.chooseLibrary()}>
						更换文件夹
					</button>
				</div>
			);
		case "外观与配色":
			return <Appearance />;
		case "编辑器":
			return <EditorOptions />;
		case "Agent":
			return <AgentOptions source={source} />;
		case "TeX 资源":
			return (
				<TexResources
					studio={"studio" in source ? source.studio : undefined}
					address={
						"studio" in source
							? source.studio.ws.rpc.address
							: source.library.home
					}
				/>
			);
		case "快捷键":
			return (
				<div className="setting-grid">
					<Shortcuts keys={keys} set={(keys) => state.setState({ keys })} />
				</div>
			);
		case "双语与布局": {
			const { reset: _reset, ...layouts } = presets;
			return (
				<>
					<div className="setting">
						<span>
							默认布局<small>仅用于尚未保存布局的项目</small>
						</span>
						<Segments
							name="默认布局"
							items={layouts}
							value={layout}
							choose={(layout) => state.setState({ layout })}
						/>
					</div>
					<Slider
						id="retries"
						name="翻译请求自动重试"
						min={0}
						max={5}
						step={1}
						unit=" 次"
					/>
					{"studio" in source ? (
						<Layout studio={source.studio} />
					) : (
						<p className="empty">打开项目后，可在这里管理术语表。</p>
					)}
				</>
			);
		}
	}
}
export function Settings(
	props: Source & {
		prefs: Preferences;
		initial?: (typeof sections)[number] | undefined;
		close: () => void;
	},
) {
	const [section, select] = useState<(typeof sections)[number]>(
		props.initial ?? sections[0],
	);
	return (
		<Dialog name="walnut 设置" style="settings" close={props.close}>
			<Options value={props.prefs}>
				<div className="settings-body">
					<div className="sections">
						<h2>walnut 设置</h2>
						{sections.map((s) => (
							<button
								type="button"
								key={s}
								aria-current={section === s}
								onClick={() => select(s)}
							>
								{s}
							</button>
						))}
					</div>
					<div className="settings-main">
						<h2>
							{section}
							<button type="button" aria-label="关闭设置" onClick={props.close}>
								×
							</button>
						</h2>
						<div className="settings-content" key={section}>
							<Content section={section} source={props} />
						</div>
					</div>
				</div>
			</Options>
		</Dialog>
	);
}
