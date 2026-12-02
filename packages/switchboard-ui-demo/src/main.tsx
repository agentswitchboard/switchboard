import { ToastRegion } from '@agent-collaboration/switchboard-ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './preview-fonts.css';
import { SwitchboardPrototypeApp } from './prototype-app';

const rootElement = document.getElementById('root');
if (rootElement === null) {
	throw new Error('Root element #root not found');
}

createRoot(rootElement).render(
	<StrictMode>
		<SwitchboardPrototypeApp />
		<ToastRegion />
	</StrictMode>,
);
