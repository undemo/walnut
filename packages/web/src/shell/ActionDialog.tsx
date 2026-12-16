import { useState } from "react";
import { create } from "zustand";
import { Dialog } from "./Dialog.tsx";

type Action = {
	title: string;
	message?: string;
	initial?: string;
	submit: string;
	run: (value: string) => void;
};

const useAction = create<Action | null>(() => null);
export function requestAction(action: Action | null) {
	useAction.setState(action, true);
}

function Form({ action }: { action: Action }) {
	const [value, set] = useState(action.initial ?? "");
	const disabled =
		action.initial !== undefined &&
		(!value.trim() || value.trim() === action.initial);
	const close = () => requestAction(null);
	return (
		<Dialog
			style="project-dialog action-dialog"
			name={action.title}
			close={close}
		>
			<form
				className="import-body"
				onSubmit={(e) => {
					e.preventDefault();
					if (disabled) return;
					close();
					action.run(value.trim());
				}}
			>
				<h2>{action.title}</h2>
				{action.initial !== undefined && (
					<input
						aria-label={action.title}
						value={value}
						onFocus={(e) => e.currentTarget.select()}
						onChange={(e) => set(e.target.value)}
					/>
				)}
				{action.message && <p>{action.message}</p>}
				<div className="actions">
					<button type="button" onClick={close}>
						取消
					</button>
					<button type="submit" className="create-project" disabled={disabled}>
						{action.submit}
					</button>
				</div>
			</form>
		</Dialog>
	);
}

export function ActionDialog() {
	const action = useAction();
	return action && <Form action={action} />;
}
