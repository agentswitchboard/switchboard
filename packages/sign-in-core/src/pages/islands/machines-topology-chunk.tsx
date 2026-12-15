import {
	MachinesTopologyMap,
	type MachinesTopologyMapProps,
} from '@agent-collaboration/switchboard-auth-ui/machines-topology';
import type { ReactElement } from 'react';

import { signInTopologyStylesheetPath } from '../../../__generated__/sign-in-topology-path';

export default function MachinesTopologyChunk(props: MachinesTopologyMapProps): ReactElement {
	return (
		<>
			<link
				rel="stylesheet"
				href={signInTopologyStylesheetPath}
				precedence="switchboard-topology"
			/>
			<MachinesTopologyMap {...props} />
		</>
	);
}
