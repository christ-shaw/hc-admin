import React from 'react';
import { createRoot } from 'react-dom/client';
import 'tdesign-react/es/style/index.css';
import '../../src/styles/index.css';
import { DirectShipping } from '../../src/pages/DirectShipping';
createRoot(document.getElementById('root')!).render(<main className="min-h-screen bg-gray-100"><DirectShipping /></main>);
