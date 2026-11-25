import { createRoot } from 'react-dom/client';
import { Popup } from './Popup';
import '../../src/ui/floating.css';
import './style.css';

document.documentElement.classList.add('fw-app');
document.documentElement.dataset.theme = 'dark';
createRoot(document.getElementById('root')!).render(<Popup />);
