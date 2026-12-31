//! Keep each D3DKMT adapter handle alive through the final identity check.
use super::{Adapter, Id, Layout, Sizes, Status};
use windows_sys::{
    core::GUID,
    Wdk::Graphics::Direct3D::*,
    Win32::Foundation::{
        NTSTATUS, STATUS_ACCESS_DENIED, STATUS_BUFFER_TOO_SMALL, STATUS_INVALID_PARAMETER,
        STATUS_NOT_IMPLEMENTED, STATUS_NOT_SUPPORTED, STATUS_PRIVILEGE_NOT_HELD, STATUS_SUCCESS,
    },
};

// Match the SDK's AMD64 C_ASSERT for the in/out buffer in d3dkmthk.h.
#[cfg(target_arch = "x86_64")]
const _: () = assert!(std::mem::size_of::<D3DKMT_QUERYSTATISTICS>() == 0x328);

fn check(status: NTSTATUS) -> Result<(), Status> {
    match status {
        STATUS_SUCCESS => Ok(()),
        STATUS_ACCESS_DENIED | STATUS_PRIVILEGE_NOT_HELD => Err(Status::Denied),
        STATUS_BUFFER_TOO_SMALL
        | STATUS_INVALID_PARAMETER
        | STATUS_NOT_IMPLEMENTED
        | STATUS_NOT_SUPPORTED => Err(Status::Unsupported),
        _ => Err(Status::Missing),
    }
}

pub(super) struct Card(D3DKMT_ADAPTERINFO);

impl Drop for Card {
    fn drop(&mut self) {
        // SAFETY: one owned handle per successful enumeration entry.
        unsafe {
            D3DKMTCloseAdapter(&D3DKMT_CLOSEADAPTER {
                hAdapter: self.0.hAdapter,
            });
        }
    }
}

pub(super) fn enumerate() -> Result<Vec<Card>, Status> {
    // On overflow, reject the entire set instead of missing a duplicate.
    let mut slots = [D3DKMT_ADAPTERINFO::default(); 64];
    let mut request = D3DKMT_ENUMADAPTERS2 {
        NumAdapters: slots.len() as u32,
        pAdapters: slots.as_mut_ptr(),
    };
    // SAFETY: the output buffer is writable for NumAdapters entries, and
    // handles are returned only on success. Take ownership before filtering.
    check(unsafe { D3DKMTEnumAdapters2(&mut request) })?;
    let cards: Vec<_> = slots
        .into_iter()
        .take(request.NumAdapters as usize)
        .map(Card)
        .collect();
    if cards.len() != request.NumAdapters as usize {
        return Err(Status::Unsupported);
    }
    Ok(cards)
}

impl Card {
    /// SAFETY: T must match the adapter info class and accept zero inputs.
    unsafe fn info<T: Default>(&self, class: KMTQUERYADAPTERINFOTYPE) -> Result<T, Status> {
        let mut data = T::default();
        let mut request = D3DKMT_QUERYADAPTERINFO {
            hAdapter: self.0.hAdapter,
            Type: class,
            pPrivateDriverData: (&raw mut data).cast(),
            PrivateDriverDataSize: std::mem::size_of::<T>() as u32,
        };
        // SAFETY: class and buffer type agree by the caller's contract.
        check(unsafe { D3DKMTQueryAdapterInfo(&mut request) })?;
        Ok(data)
    }

    fn stats(
        &self,
        mut request: D3DKMT_QUERYSTATISTICS,
    ) -> Result<D3DKMT_QUERYSTATISTICS_RESULT, Status> {
        request.AdapterLuid = self.0.AdapterLuid;
        // SAFETY: in/out despite the const SDK declaration. The whole
        // structure is writable. hProcess stays null on global queries.
        check(unsafe { D3DKMTQueryStatistics(&raw mut request) })?;
        Ok(request.QueryResult)
    }
}

impl Adapter for Card {
    fn id(&self) -> Result<Id, Status> {
        // SAFETY: ADAPTERGUID returns a binary GUID.
        let g: GUID = unsafe { self.info(KMTQAITYPE_ADAPTERGUID) }?;
        let l = self.0.AdapterLuid;
        Ok(Id {
            guid: (u128::from(g.data1) << 96)
                | (u128::from(g.data2) << 80)
                | (u128::from(g.data3) << 64)
                | u128::from(u64::from_be_bytes(g.data4)),
            luid: (u64::from(l.HighPart as u32) << 32) | u64::from(l.LowPart),
        })
    }

    fn layout(&self) -> Result<Layout, Status> {
        // SAFETY: each type matches its adapter info class. Value is the
        // complete bitfield. ADAPTER selects the AdapterInformation member.
        unsafe {
            let flags: D3DKMT_ADAPTERTYPE = self.info(KMTQAITYPE_ADAPTERTYPE)?;
            let physical: D3DKMT_PHYSICAL_ADAPTER_COUNT =
                self.info(KMTQAITYPE_PHYSICALADAPTERCOUNT)?;
            let stats = self
                .stats(D3DKMT_QUERYSTATISTICS {
                    Type: D3DKMT_QUERYSTATISTICS_ADAPTER,
                    ..Default::default()
                })?
                .AdapterInformation;
            Ok(Layout {
                flags: flags.Anonymous.Value,
                physical: physical.Count,
                nodes: stats.NodeCount,
                segments: stats.NbSegments,
            })
        }
    }

    fn sizes(&self) -> Result<Sizes, Status> {
        // SAFETY: GETSEGMENTGROUPSIZE uses physical adapter index 0 for a
        // single physical GPU. LegacyInfo and both group sizes are outputs.
        let info: D3DKMT_SEGMENTGROUPSIZEINFO =
            unsafe { self.info(KMTQAITYPE_GETSEGMENTGROUPSIZE) }?;
        Ok(Sizes {
            video: info.LegacyInfo.DedicatedVideoMemorySize,
            dedicated_system: info.LegacyInfo.DedicatedSystemMemorySize,
            local: info.LocalMemory,
            nonlocal: info.NonLocalMemory,
        })
    }

    fn running_time(&self, node: u32) -> Result<i64, Status> {
        let mut request = D3DKMT_QUERYSTATISTICS {
            Type: D3DKMT_QUERYSTATISTICS_NODE,
            ..Default::default()
        };
        request.Anonymous.QueryNode = D3DKMT_QUERYSTATISTICS_QUERY_NODE { NodeId: node };
        // SAFETY: NODE selects NodeInformation. GlobalInformation covers all
        // contexts on this engine, not just work submitted by the system.
        Ok(unsafe {
            self.stats(request)?
                .NodeInformation
                .GlobalInformation
                .RunningTime
        })
    }

    fn resident(&self, segment: u32) -> Result<(u32, u64), Status> {
        let mut request = D3DKMT_QUERYSTATISTICS {
            Type: D3DKMT_QUERYSTATISTICS_SEGMENT,
            ..Default::default()
        };
        request.Anonymous.QuerySegment =
            D3DKMT_QUERYSTATISTICS_QUERY_SEGMENT { SegmentId: segment };
        // SAFETY: SEGMENT selects SegmentInformation on success.
        let info = unsafe { self.stats(request)?.SegmentInformation };
        Ok((info.Aperture, info.BytesResident))
    }
}
