/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        surface: '#0f1117',
        panel: '#161a25',
        border: '#1e2230',
        accent: '#2962ff',
        bid: '#26a69a',
        ask: '#ef5350',
      },
      fontSize: {
        xxs: '0.65rem',
      },
      opacity: {
        15: '0.15',
        25: '0.25',
      },
    },
  },
  plugins: [],
};
