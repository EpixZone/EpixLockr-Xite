# The xID photo Lockr

Open your name in xID and choose **Add photo** or **Change photo**.
Check the square preview before you publish. xID prepares a small PNG locally.
Confirm publication, then approve the profile update in your wallet. Only the
address and content digest go into the profile. A profile update can cost a
chain fee.

If nobody has received the picture yet, keep the node online and retry.
Choosing to use the local copy means other people may need your node online
to load it. Cancelling the wallet step leaves the old profile pointer in place
but the new picture may already be public. After a replacement, a reader
looking for the old digest may see a placeholder until you finish saving.

## What peers receive

The shared photo Lockr is a separate signed Xite at
`epix1da5w4e578naeam55ww0uz4mfm0qplh9khr0vdff4et43ag0rykaqaza802`.
It gives each linked name one public slot at `data/users/<name>.epix/avatar.png`.
A user signs their own directory. The store owner signs the shell and the
directory rules. Never put secrets, personal files or user directories in a
release of this Xite.

EpixNet checks the signed slot and the profile digest before handing a picture
to an app. A cold node needs the small shell, the directory rules and the
requested user's signed directory. Ordinary readers can answer exact requests
for pictures they have without asking for every user. The automatic read
permission covers only this store's profile PNGs. Personal Lockrs still need
a separate grant.

Pictures are public. Peers can learn which picture a node requests or holds.
Removing a link from a profile cannot recall files that have already been
published. Clearing the profile link does not delete the signed slot.

## Start a seed

Use a current EpixNet build with selective sync and the public file commands.
From the repository root, choose an empty output directory and run

    python3 scripts/package-xid.py --server /path/to/epix-server --output /path/to/output

The script copies only the five signed public files. It imports and verifies
the bundle in a fresh temporary profile. It needs no publisher key. Import
the resulting ZIP into a node that will stay online.

    epix-server --data-dir /path/to/seed importBundle /path/to/output/<address>.zip

On the seed, add the address to **Config → Storage → Mirror Xite user
directories** and keep the node reachable.
Regular readers use selective sync. Do not ship a publisher profile or any
account keys with a seed.

The root address is pinned by EpixNet and the avatar clients. Changing these
signed assets requires the original publisher to re-sign the affected
manifests. Running the personal Lockr build makes a different Xite.
