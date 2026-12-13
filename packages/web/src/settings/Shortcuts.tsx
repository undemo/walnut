import { useState } from "react";
import {
	binding,
	type Command,
	combination,
	commands,
	label,
	shortcuts,
} from "../shell/keys.ts";

interface Props {
	keys: Record<string, string>;
	set: (keys: Record<string, string>) => void;
}
function useRecording({ keys, set }: Props) {
	const [editing, start] = useState<Command>();
	const [error, warn] = useState("");
	function record(e: React.KeyboardEvent, id: Command) {
		if (editing !== id) return;
		e.preventDefault();
		const key = combination(e.nativeEvent);
		if (!key) return;
		if (key === "Escape") {
			start(undefined);
			warn("");
			return;
		}
		const conflict = commands.find((c) => c !== id && binding(c, keys) === key);
		if (conflict) return warn(`已用于「${shortcuts[conflict][0]}」`);
		if (!key.includes("+") && !/^F\d+$/.test(key))
			return warn("请搭配修饰键，避免影响输入");
		set({ ...keys, [id]: key });
		start(undefined);
		warn("");
	}
	return { editing, start, warn, error, record };
}
export function Shortcuts(props: Props) {
	const { keys, set } = props;
	const { editing, start, warn, error, record } = useRecording(props);
	return (
		<>
			<button type="button" onClick={() => set({})}>
				恢复默认快捷键
			</button>
			<div className="setting">
				Agent 消息换行<kbd>Shift + Enter</kbd>
			</div>
			{commands.map((id) => (
				<div className="setting" key={id}>
					{shortcuts[id][0]}
					<button
						type="button"
						data-recording={editing === id}
						onBlur={() => {
							start(undefined);
							warn("");
						}}
						onClick={() => start(id)}
						onKeyDown={(e) => record(e, id)}
					>
						<kbd>{editing === id ? "按下新组合键" : label(id, keys)}</kbd>
					</button>
					{editing === id && error && <small role="alert">{error}</small>}
				</div>
			))}
		</>
	);
}
