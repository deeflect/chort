import { createRoot } from 'react-dom/client';
import { Welcome } from './boards/welcome.board';
import './tokens.css';

createRoot(document.getElementById('root')!).render(<Welcome />);
