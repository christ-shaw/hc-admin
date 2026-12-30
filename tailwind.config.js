/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['PingFang-SC', 'system-ui', '-apple-system', 'sans-serif'],
      },
      colors: {
        primary: {
          DEFAULT: '#2563EB',
          hover: '#1D4ED8',
          light: '#4787F0',
        },
        canvas: '#F5F7FA',
        ink: '#172033',
        muted: '#596579',
        line: '#E2E8F0',
        sidebar: {
          DEFAULT: '#122440',
          hover: '#243447',
        },
        success: '#059669',
        danger: '#DC2626',
        warning: '#D97706',
      },
    },
  },
  plugins: [
    require('tailwindcss-animate'),
  ],
}
