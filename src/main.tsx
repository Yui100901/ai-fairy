import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { FloatingPet, Workbench } from './App'
import { desktop } from './desktop'
import { petFromSearch } from './preview/model'
import './style.css'

const pet = petFromSearch(location.search)
if (pet) document.documentElement.classList.add('floating')
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {pet ? <FloatingPet pet={pet} host={desktop} /> : <Workbench host={desktop} />}
  </StrictMode>,
)
