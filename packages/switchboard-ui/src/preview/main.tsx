import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';

import '../tokens/theme.css';
import '../topology/topology.css';
import './preview-fonts.css';
import { SwitchboardPrototypeApp } from './prototype-app';

const rootElement = document.getElementById('root');
if (rootElement === null) {
	throw new Error('Root element #root not found');
}

createRoot(rootElement).render(
	<StrictMode>
		<SwitchboardPrototypeApp />
		<Toaster theme="dark" position="bottom-right" />
	</StrictMode>,
);
