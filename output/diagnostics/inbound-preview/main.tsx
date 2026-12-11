import React from 'react';
import { createRoot } from 'react-dom/client';
import 'tdesign-react/es/style/index.css';
import '../../../src/styles/index.css';
import { InboundList } from '../../../src/pages/InboundList';
createRoot(document.getElementById('root')!).render(<main className="p-6"><p>本地测试数据，不连接云端</p><InboundList /></main>);
