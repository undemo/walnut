import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useStudio } from "./workspace.ts";
export function Dialog({
	children,
	name,
	style,
}: {
	children: ReactNode;
	name: string;
	style: string;
}) {
	const studio = useStudio();
	const ref = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const dialog = ref.current;
		dialog?.showModal();
		return () => dialog?.close();
	}, []);
	return (
		<dialog
			className={style}
			ref={ref}
			aria-label={name}
			onCancel={(e) => {
				e.preventDefault();
				studio.open(null);
			}}
			onPointerDown={(e) => {
				if (e.target === e.currentTarget) studio.open(null);
			}}
		>
			{children}
		</dialog>
	);
}
