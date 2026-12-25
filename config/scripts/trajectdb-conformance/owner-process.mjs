// A second Quirky process as the store sees one: its own owner on the same folder.
import process from 'node:process'
import { loadProduct } from './product-bundle.mjs'

const [bundle, folder] = process.argv.slice(2)
const owner = loadProduct(bundle).createTrajectoryStoreOwner(folder)
process.once('disconnect', () => void owner.close().then(() => process.exit(0)))
process.send(await owner.check())
