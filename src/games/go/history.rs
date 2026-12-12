use super::config::Ko;
use std::rc::Rc;

// A branch shares its exact predecessor boards. The fingerprint only filters candidates.
#[derive(Clone)]
pub struct History {
    pub cells: Vec<usize>,
    hash: u64,
    slot: usize,
    previous: Option<Rc<History>>,
}
// Long replays can release an entire ancestry at once. Stop at the first shared branch.
impl Drop for History {
    fn drop(&mut self) {
        let mut link = self.previous.take();
        while let Some(mut parent) = link.and_then(Rc::into_inner) {
            link = parent.previous.take();
        }
    }
}
fn key(site: usize, stone: usize) -> u64 {
    if stone == 0 {
        return 0;
    }
    let x = ((site as u64) << 32) | stone as u64;
    let x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    let x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
    x ^ (x >> 31)
}
impl History {
    pub fn new(cells: Vec<usize>, slot: usize, previous: Option<Rc<Self>>) -> Rc<Self> {
        let hash = cells
            .iter()
            .enumerate()
            .fold(0, |hash, (i, &s)| hash ^ key(i, s));
        Rc::new(Self {
            cells,
            slot,
            hash,
            previous,
        })
    }
    pub fn repeats(
        &self,
        rule: Ko,
        slot: usize,
        at: usize,
        stone: usize,
        removed: &[usize],
    ) -> bool {
        let mut hash = self.hash ^ key(at, stone);
        for &i in removed {
            hash ^= key(i, if i == at { stone } else { self.cells[i] })
        }
        let mut prior = if rule == Ko::Simple {
            self.previous.as_deref()
        } else {
            Some(self)
        };
        while let Some(h) = prior {
            if h.hash == hash
                && (rule != Ko::Situational || slot == h.slot)
                && h.cells.iter().enumerate().all(|(i, &v)| {
                    v == if removed.contains(&i) {
                        0
                    } else if i == at {
                        stone
                    } else {
                        self.cells[i]
                    }
                })
            {
                return true;
            }
            if rule == Ko::Simple {
                break;
            }
            prior = h.previous.as_deref();
        }
        false
    }
}
