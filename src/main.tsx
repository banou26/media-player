import { createRoot } from 'react-dom/client'
import { css, Global } from '@emotion/react'
import '@fontsource-variable/montserrat'

import Home from './routes/home'

const globalStyle = css`
  *, *::before, *::after {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }

  html {
    font-size: 62.5%;
    height: 100%;
    width: 100%;
  }

  body {
    /* dvh, not vh: a mobile browser counts its collapsing address bar in vh, so a 100vh player is
       taller than the screen and its control bar sits under the chrome until the user scrolls. FKN's bar, once
       docked, takes its own room off the top. */
    height: calc(100dvh - var(--fkn-inset-top, 0px));
    width: 100%;
    font-size: 1.6rem;
    font-family: 'Montserrat Variable', Montserrat, system-ui, sans-serif;
    color: #fff;
    background: #000;
    overflow: hidden;
    overscroll-behavior: none;
  }

  body > div {
    height: 100%;
    width: 100%;
  }
`

const mountElement = document.createElement('div')
const root = createRoot(document.body.appendChild(mountElement))

root.render(
  <>
    <Global styles={globalStyle} />
    <Home />
  </>,
)
